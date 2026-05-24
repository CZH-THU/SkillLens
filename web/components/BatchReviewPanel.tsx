"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { Lang } from "@/lib/i18n/messages";
import type { SkillTypeChoice } from "@/components/Uploader";
import BatchStatsPanel from "@/components/BatchStatsPanel";
import { RUBRIC } from "@/lib/rubric/rubric";
import { parseSkill } from "@/lib/spec/parser";
import { aggregateScore, type GeneralWeightOverrides } from "@/lib/scoring/aggregate";
import {
  type BatchAggregateStats,
  type BatchSkillScoreEntry,
  computeBatchAggregateStats,
  dimensionPercent,
  pillarPercent,
  roundStat,
} from "@/lib/scoring/batch-stats";
import { downloadBatchScoresCsv } from "@/lib/scoring/batch-csv";
import { runSkillDeepReview } from "@/lib/scoring/run-skill-deep-review";
import { skillInstanceKey, type LoadedSkill } from "@/lib/spec/loader";
import type { CheckResult, ScoreReport, ValueType } from "@/lib/rubric/types";
import type { LlmReviewResponse } from "@/lib/llm/types";
import type { MarketSurveyResult } from "@/lib/market/types";
import type { FinanceScenarioId } from "@/lib/domain/finance";
import { buildFinanceExpertReport } from "@/lib/domain/finance-score";
import type { FinanceWeightOverrides } from "@/lib/domain/finance-score";

type ReviewMode = "general" | "finance";

type LlmState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "ok"; response: LlmReviewResponse }
  | { status: "error"; message: string; reason: string; httpStatus?: number };

export type SkillRunState = {
  llmResults: Map<string, CheckResult> | null;
  llmMeta: { valueType?: ValueType; reason?: string } | null;
  llmState: LlmState;
  llmEnabled: boolean;
  retryNonce: number;
  marketSurvey: MarketSurveyResult | null;
};

export const DEFAULT_SKILL_RUN_STATE: SkillRunState = {
  llmResults: null,
  llmMeta: null,
  llmState: { status: "idle" },
  llmEnabled: false,
  retryNonce: 0,
  marketSurvey: null,
};

interface Props {
  lang: Lang;
  batchSkills: LoadedSkill[];
  runStates: Record<string, SkillRunState>;
  setRunStates: React.Dispatch<React.SetStateAction<Record<string, SkillRunState>>>;
  activeBatchIndex: number;
  setActiveBatchIndex: (index: number) => void;
  reviewMode: ReviewMode;
  financeScenario: FinanceScenarioId;
  financeWeights: FinanceWeightOverrides;
  weights: GeneralWeightOverrides;
  skillTypeChoice: SkillTypeChoice;
  onOrchestratorRunningChange?: (running: boolean) => void;
}

function skillLabel(item: LoadedSkill): string {
  return item.packagePath ? `${item.rootName} (${item.packagePath})` : item.rootName;
}

function buildEntry(
  item: LoadedSkill,
  state: SkillRunState,
  opts: {
    lang: Lang;
    weights: GeneralWeightOverrides;
    skillTypeChoice: SkillTypeChoice;
    reviewMode: ReviewMode;
    financeScenario: FinanceScenarioId;
    financeWeights: FinanceWeightOverrides;
  },
): BatchSkillScoreEntry {
  const key = skillInstanceKey(item);
  const parsed = parseSkill({
    rawText: item.rawText,
    files: item.files,
    entryFile: item.entryFile,
  });
  const base = aggregateScore(parsed, RUBRIC, {
    weightOverrides: opts.weights,
    llmResults: state.llmResults ?? undefined,
    language: opts.lang,
    skillType: opts.skillTypeChoice,
  });
  const report: ScoreReport = {
    ...base,
    valueType: state.llmMeta?.valueType,
    valueTypeReason: state.llmMeta?.reason,
  };
  const financeReport =
    opts.reviewMode === "finance" && state.llmResults
      ? buildFinanceExpertReport(state.llmResults, opts.financeScenario, opts.financeWeights)
      : null;
  return {
    key,
    label: skillLabel(item),
    report,
    llmComplete: report.llmComplete,
    financeReport,
  };
}

export default function BatchReviewPanel({
  lang,
  batchSkills,
  runStates,
  setRunStates,
  activeBatchIndex,
  setActiveBatchIndex,
  reviewMode,
  financeScenario,
  financeWeights,
  weights,
  skillTypeChoice,
  onOrchestratorRunningChange,
}: Props) {
  const zh = lang === "zh";
  const abortRef = useRef<AbortController | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    currentLabel: string;
  } | null>(null);

  const entryOpts = useMemo(
    () => ({
      lang,
      weights,
      skillTypeChoice,
      reviewMode,
      financeScenario,
      financeWeights,
    }),
    [lang, weights, skillTypeChoice, reviewMode, financeScenario, financeWeights],
  );

  const batchScoreEntries = useMemo(
    () =>
      batchSkills.map((item) => {
        const key = skillInstanceKey(item);
        const state = runStates[key] ?? DEFAULT_SKILL_RUN_STATE;
        return buildEntry(item, state, entryOpts);
      }),
    [batchSkills, runStates, entryOpts],
  );

  const batchAggregateStats: BatchAggregateStats = useMemo(
    () => computeBatchAggregateStats(batchScoreEntries),
    [batchScoreEntries],
  );

  const completedCount = batchScoreEntries.filter((e) => e.llmComplete).length;
  const failedCount = batchSkills.filter((item) => {
    const s = runStates[skillInstanceKey(item)] ?? DEFAULT_SKILL_RUN_STATE;
    return s.llmState.status === "error";
  }).length;
  const pendingCount = batchSkills.length - completedCount - failedCount;

  const setSkillState = useCallback(
    (key: string, updater: (prev: SkillRunState) => SkillRunState) => {
      setRunStates((prev) => ({
        ...prev,
        [key]: updater(prev[key] ?? DEFAULT_SKILL_RUN_STATE),
      }));
    },
    [setRunStates],
  );

  const runReviewForKey = useCallback(
    async (key: string, signal: AbortSignal) => {
      const item = batchSkills.find((s) => skillInstanceKey(s) === key);
      if (!item) return;

      setSkillState(key, (prev) => ({
        ...prev,
        llmState: { status: "running" },
        marketSurvey: null,
      }));

      const parsed = parseSkill({
        rawText: item.rawText,
        files: item.files,
        entryFile: item.entryFile,
      });

      let result: Awaited<ReturnType<typeof runSkillDeepReview>>;
      try {
        result = await runSkillDeepReview(parsed, RUBRIC, {
          signal,
          lang,
          reviewMode,
          financeScenario,
          skillType: skillTypeChoice,
        });
      } catch {
        if (signal.aborted) {
          setSkillState(key, (prev) =>
            prev.llmState.status === "running"
              ? { ...prev, llmState: { status: "idle" } }
              : prev,
          );
        }
        return;
      }

      if (signal.aborted || "aborted" in result) {
        setSkillState(key, (prev) =>
          prev.llmState.status === "running"
            ? { ...prev, llmState: { status: "idle" } }
            : prev,
        );
        return;
      }

      if (result.ok) {
        setSkillState(key, (prev) => ({
          ...prev,
          llmResults: result.llmResults,
          llmMeta: result.llmMeta,
          llmState: { status: "ok", response: result.response },
          marketSurvey: result.marketSurvey,
          llmEnabled: true,
        }));
      } else {
        setSkillState(key, (prev) => ({
          ...prev,
          llmState: {
            status: "error",
            message: result.message,
            reason: result.reason,
            httpStatus: result.httpStatus,
          },
          marketSurvey: result.marketSurvey,
          llmEnabled: true,
        }));
      }
    },
    [batchSkills, setSkillState, lang, reviewMode, financeScenario, skillTypeChoice],
  );

  const keysNeedingReview = useCallback(() => {
    return batchSkills
      .map((item) => skillInstanceKey(item))
      .filter((key) => {
        const state = runStates[key] ?? DEFAULT_SKILL_RUN_STATE;
        if (state.llmState.status === "running") return false;
        if (state.llmState.status === "ok") {
          const item = batchSkills.find((s) => skillInstanceKey(s) === key)!;
          const entry = buildEntry(item, state, entryOpts);
          return !entry.llmComplete;
        }
        return true;
      });
  }, [batchSkills, runStates, entryOpts]);

  const runBatch = useCallback(
    async (keys: string[]) => {
      if (keys.length === 0 || batchRunning) return;
      const ctl = new AbortController();
      abortRef.current = ctl;
      setBatchRunning(true);
      onOrchestratorRunningChange?.(true);
      setProgress({ done: 0, total: keys.length, currentLabel: "" });

      try {
        for (let i = 0; i < keys.length; i++) {
          if (ctl.signal.aborted) break;
          const key = keys[i]!;
          const item = batchSkills.find((s) => skillInstanceKey(s) === key);
          setProgress({
            done: i,
            total: keys.length,
            currentLabel: item ? skillLabel(item) : key,
          });
          await runReviewForKey(key, ctl.signal);
          if (ctl.signal.aborted) break;
          setProgress({ done: i + 1, total: keys.length, currentLabel: "" });
        }
      } catch {
        // aborted mid-batch — state already reset per skill
      }

      setProgress(null);
      setBatchRunning(false);
      onOrchestratorRunningChange?.(false);
      abortRef.current = null;
    },
    [batchRunning, batchSkills, runReviewForKey, onOrchestratorRunningChange],
  );

  const stopBatch = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setProgress(null);
    setBatchRunning(false);
    onOrchestratorRunningChange?.(false);
  };

  const pillarCols = RUBRIC.pillars;
  const dimensionCols = RUBRIC.pillars.flatMap((p) =>
    p.dimensions.map((d) => ({ ...d, pillarId: p.id })),
  );

  return (
    <section className="glass rounded-2xl p-4 space-y-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <p className="text-xs text-slate-500">
            {zh ? "批量上传的 Skill 包" : "Batch uploaded skill packages"}
          </p>
          <h2 className="text-xl font-semibold text-brand-900">
            {batchSkills.length} {zh ? "个 skill" : "skills"}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {zh
              ? `深度评测完成 ${completedCount} · 失败 ${failedCount} · 待评测 ${pendingCount}`
              : `Deep review done ${completedCount} · failed ${failedCount} · pending ${pendingCount}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            disabled={batchRunning || keysNeedingReview().length === 0}
            onClick={() => runBatch(keysNeedingReview())}
            className="rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white px-4 py-2.5 text-sm font-medium"
          >
            {zh ? "一键批量深度评测" : "Run batch deep review"}
          </button>
          {batchRunning && (
            <button
              type="button"
              onClick={stopBatch}
              className="rounded-xl border border-rose-200 text-rose-700 hover:bg-rose-50 px-4 py-2.5 text-sm"
            >
              {zh ? "停止" : "Stop"}
            </button>
          )}
          <button
            type="button"
            disabled={completedCount === 0}
            onClick={() =>
              downloadBatchScoresCsv(batchScoreEntries, lang, "skilllens-batch", {
                includeFinance: reviewMode === "finance",
              })
            }
            className="rounded-xl border border-brand-200 text-brand-800 hover:bg-brand-50 disabled:opacity-50 px-4 py-2.5 text-sm"
          >
            {zh ? "导出 CSV" : "Export CSV"}
          </button>
        </div>
      </div>

      {(batchRunning || progress) && (
        <div className="rounded-xl bg-violet-50 ring-1 ring-violet-200 p-4 space-y-2">
          <div className="flex justify-between text-sm text-violet-900">
            <span>
              {progress?.currentLabel
                ? `${zh ? "正在评测" : "Reviewing"}: ${progress.currentLabel}`
                : zh ? "批量评测中…" : "Batch review running…"}
            </span>
            <span className="font-mono tabular-nums">
              {progress ? `${progress.done}/${progress.total}` : "—"}
            </span>
          </div>
          <div className="h-2 rounded-full bg-violet-200/80 overflow-hidden">
            <div
              className="h-full bg-violet-600 transition-all duration-300"
              style={{
                width: progress && progress.total > 0
                  ? `${(progress.done / progress.total) * 100}%`
                  : "0%",
              }}
            />
          </div>
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {batchSkills.map((item, index) => {
          const key = skillInstanceKey(item);
          const itemState = runStates[key] ?? DEFAULT_SKILL_RUN_STATE;
          const entry = batchScoreEntries[index]!;
          const statusLabel =
            itemState.llmState.status === "ok" && entry.llmComplete
              ? zh ? "深度评测完成" : "Deep review done"
              : itemState.llmState.status === "error"
                ? zh ? "评测失败" : "Failed"
                : itemState.llmState.status === "running"
                  ? zh ? "评测中…" : "Running…"
                  : zh ? "待深度评测" : "Pending";
          const scoreLabel =
            entry.llmComplete ? `${roundStat(entry.report.total, 1)}` : "—";

          return (
            <div
              key={key}
              className={[
                "rounded-2xl border px-4 py-3 transition",
                index === activeBatchIndex
                  ? "border-brand-500 bg-brand-50 shadow-sm"
                  : "border-slate-200 bg-white/90",
              ].join(" ")}
            >
              <button
                type="button"
                onClick={() => setActiveBatchIndex(index)}
                className="w-full text-left"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-brand-900 truncate">{item.rootName}</div>
                    <div className="text-[12px] text-slate-500 truncate">
                      {item.packagePath || item.entryFile}
                    </div>
                  </div>
                  <div className="text-lg font-bold font-mono text-brand-700 tabular-nums shrink-0">
                    {scoreLabel}
                  </div>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">{statusLabel}</div>
              </button>
              {itemState.llmState.status === "error" && !batchRunning && (
                <button
                  type="button"
                  onClick={() => runBatch([key])}
                  className="mt-3 w-full rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-[12px] py-1.5"
                >
                  {zh ? "重新深度评测" : "Retry deep review"}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {completedCount > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-brand-900">
            {zh ? "全部 Skill 深度评测分数" : "All skills — deep review scores"}
          </h3>
          <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200/80 max-h-[28rem] overflow-y-auto">
            <table className="w-full text-sm min-w-[720px]">
              <thead className="sticky top-0 bg-slate-50/95 z-[2]">
                <tr className="text-[11px] uppercase tracking-wide text-slate-500 text-left">
                  <th className="px-3 py-2 sticky left-0 bg-slate-50/95 z-[3]">{zh ? "Skill" : "Skill"}</th>
                  <th className="px-3 py-2 text-right">{zh ? "总分" : "Total"}</th>
                  {pillarCols.map((p) => (
                    <th key={p.id} className="px-3 py-2 text-right whitespace-nowrap max-w-[8rem] truncate">
                      {zh ? p.name_zh : p.name_en}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {batchScoreEntries.map((entry) => (
                  <tr key={entry.key} className="border-t border-slate-100">
                    <td className="px-3 py-2 font-medium text-brand-900 sticky left-0 bg-white/95 z-[1] max-w-[180px] truncate">
                      {entry.label}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {entry.llmComplete ? roundStat(entry.report.total, 1) : "—"}
                    </td>
                    {pillarCols.map((p) => {
                      const pillar = entry.report.pillars.find((x) => x.id === p.id);
                      const pct = pillar ? pillarPercent(pillar) : null;
                      return (
                        <td key={p.id} className="px-3 py-2 text-right font-mono text-slate-600 tabular-nums">
                          {pct != null && entry.llmComplete ? roundStat(pct, 1) : "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <details className="rounded-xl ring-1 ring-slate-200/80">
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-brand-800">
              {zh ? "各维度得分明细" : "Dimension scores (detail)"}
            </summary>
            <div className="overflow-x-auto max-h-[24rem] overflow-y-auto border-t border-slate-100">
              <table className="w-full text-sm min-w-[960px]">
                <thead className="sticky top-0 bg-slate-50/95">
                  <tr className="text-[11px] uppercase tracking-wide text-slate-500 text-left">
                    <th className="px-3 py-2 sticky left-0 bg-slate-50/95 z-[1]">{zh ? "Skill" : "Skill"}</th>
                    {dimensionCols.map((d) => (
                      <th key={d.id} className="px-3 py-2 text-right whitespace-nowrap max-w-[7rem] truncate">
                        {zh ? d.name_zh : d.name_en}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {batchScoreEntries.map((entry) => (
                    <tr key={entry.key} className="border-t border-slate-100">
                      <td className="px-3 py-2 font-medium sticky left-0 bg-white/95 z-[1] max-w-[160px] truncate">
                        {entry.label}
                      </td>
                      {dimensionCols.map((d) => {
                        let pct: number | null = null;
                        for (const pillar of entry.report.pillars) {
                          const dim = pillar.dimensions.find((x) => x.id === d.id);
                          if (dim) {
                            pct = dimensionPercent(dim);
                            break;
                          }
                        }
                        return (
                          <td key={d.id} className="px-3 py-2 text-right font-mono text-slate-600 tabular-nums text-[12px]">
                            {pct != null && entry.llmComplete ? roundStat(pct, 1) : "—"}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}

      <BatchStatsPanel
        lang={lang}
        stats={batchAggregateStats}
        showFinance={reviewMode === "finance"}
      />
    </section>
  );
}
