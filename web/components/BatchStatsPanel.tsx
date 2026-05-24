"use client";

import type { Lang } from "@/lib/i18n/messages";
import {
  type BatchAggregateStats,
  type MetricBatchStats,
  type NumericStats,
  roundStat,
} from "@/lib/scoring/batch-stats";

interface Props {
  lang: Lang;
  stats: BatchAggregateStats;
  showFinance: boolean;
}

const STAT_COLS: Array<{ key: keyof NumericStats; zh: string; en: string }> = [
  { key: "mean", zh: "平均", en: "Mean" },
  { key: "max", zh: "最高", en: "Max" },
  { key: "min", zh: "最低", en: "Min" },
  { key: "variance", zh: "方差", en: "Variance" },
  { key: "median", zh: "中位数", en: "Median" },
];

function formatCell(stats: NumericStats | null, key: keyof NumericStats): string {
  if (!stats) return "—";
  const v = stats[key];
  if (key === "count") return String(v);
  return String(roundStat(v as number, key === "variance" ? 2 : 1));
}

function StatsTable({
  lang,
  title,
  subtitle,
  rows,
  valueSuffix = "",
}: {
  lang: Lang;
  title: string;
  subtitle?: string;
  rows: Array<{ id: string; name: string; stats: NumericStats | null }>;
  valueSuffix?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2">
      <div>
        <h4 className="text-sm font-semibold text-brand-900">{title}</h4>
        {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
      <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200/80">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="bg-slate-50/90 text-left text-[11px] uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2 font-medium sticky left-0 bg-slate-50/95 z-[1]">
                {lang === "zh" ? "指标" : "Metric"}
              </th>
              {STAT_COLS.map((col) => (
                <th key={col.key} className="px-3 py-2 font-medium text-right whitespace-nowrap">
                  {lang === "zh" ? col.zh : col.en}
                  {valueSuffix ? ` (${valueSuffix})` : ""}
                </th>
              ))}
              <th className="px-3 py-2 font-medium text-right whitespace-nowrap">
                n
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-slate-100 hover:bg-brand-50/30">
                <td className="px-3 py-2 font-medium text-brand-900 sticky left-0 bg-white/95 z-[1] max-w-[200px] truncate">
                  {row.name}
                </td>
                {STAT_COLS.map((col) => (
                  <td key={col.key} className="px-3 py-2 text-right font-mono text-slate-700 tabular-nums">
                    {formatCell(row.stats, col.key)}
                  </td>
                ))}
                <td className="px-3 py-2 text-right font-mono text-slate-500 tabular-nums">
                  {row.stats?.count ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function metricRows(metrics: MetricBatchStats[], lang: Lang) {
  return metrics
    .filter((m) => m.stats != null)
    .map((m) => ({
      id: m.id,
      name: lang === "zh" ? m.nameZh : m.nameEn,
      stats: m.stats,
    }));
}

export default function BatchStatsPanel({ lang, stats, showFinance }: Props) {
  const zh = lang === "zh";
  const progress =
    stats.completedCount === 0
      ? zh
        ? "完成至少 1 个 skill 的「SkillLens 深度评测」后，将在此显示批量汇总统计。"
        : "Run SkillLens Deep Review on at least one skill to see batch aggregate statistics."
      : zh
        ? `基于 ${stats.completedCount}/${stats.totalCount} 个已完成深度评测的 skill（得分 0–100，支柱/维度为满分百分比）。`
        : `Based on ${stats.completedCount}/${stats.totalCount} skills with completed Deep Review (scores 0–100; pillars/dimensions as % of max).`;

  const totalRow = stats.total
    ? [{ id: "total", name: zh ? "总分" : "Total score", stats: stats.total }]
    : [];

  const pillarRows = metricRows(stats.pillars, lang);
  const dimensionRows = metricRows(stats.dimensions, lang);
  const financeTotalRow = stats.financeTotal
    ? [{ id: "finance-total", name: zh ? "金融专家总分" : "Finance expert total", stats: stats.financeTotal }]
    : [];
  const financePillarRows = metricRows(stats.financePillars, lang);

  return (
    <section className="glass rounded-2xl p-5 space-y-6 ring-1 ring-brand-100/80">
      <div>
        <p className="text-xs text-slate-500">
          {zh ? "批量深度评测汇总" : "Batch deep review summary"}
        </p>
        <h3 className="text-lg font-semibold text-brand-900 mt-1">
          {zh ? "跨 Skill 统计" : "Cross-skill statistics"}
        </h3>
        <p className="text-sm text-slate-600 mt-2">{progress}</p>
      </div>

      {stats.completedCount > 0 && (
        <>
          <StatsTable
            lang={lang}
            title={zh ? "总分" : "Total score"}
            rows={totalRow}
            valueSuffix={zh ? "分" : "pts"}
          />
          {pillarRows.length > 0 && (
            <StatsTable
              lang={lang}
              title={zh ? "各支柱（通用版）" : "Pillars (general)"}
              subtitle={zh ? "支柱得分占该支柱满分的百分比" : "Pillar score as % of pillar max"}
              rows={pillarRows}
              valueSuffix="%"
            />
          )}
          {dimensionRows.length > 0 && (
            <StatsTable
              lang={lang}
              title={zh ? "各维度（通用版）" : "Dimensions (general)"}
              subtitle={zh ? "维度得分占该维度满分的百分比" : "Dimension score as % of dimension max"}
              rows={dimensionRows}
              valueSuffix="%"
            />
          )}
          {showFinance && (financeTotalRow.length > 0 || financePillarRows.length > 0) && (
            <>
              {financeTotalRow.length > 0 && (
                <StatsTable
                  lang={lang}
                  title={zh ? "金融专家版总分" : "Finance expert total"}
                  rows={financeTotalRow}
                  valueSuffix={zh ? "分" : "pts"}
                />
              )}
              {financePillarRows.length > 0 && (
                <StatsTable
                  lang={lang}
                  title={zh ? "金融专家各支柱" : "Finance expert pillars"}
                  rows={financePillarRows}
                  valueSuffix="%"
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
