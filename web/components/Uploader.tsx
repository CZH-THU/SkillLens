"use client";
import { useRef, useState } from "react";
import type { Lang } from "@/lib/i18n/messages";
import { MESSAGES } from "@/lib/i18n/messages";
import { loadFromFileList, toUploadResult, type LoadedSkill } from "@/lib/spec/loader";
import type { SkillType } from "@/lib/llm/types";

export type SkillTypeChoice = SkillType | "auto";
export type UploadMode = "single" | "batch";
export type UploadResult = LoadedSkill | LoadedSkill[];

/**
 * One "load sample" button on the dropzone. Pre-bundled skills (e.g. the
 * pr-pipeline / mega-pipeline pipeline showcases) so non-uploading visitors
 * can experience both sub-skill density variants without supplying their own
 * SKILL.md package.
 */
export interface SampleEntry {
  id: string;
  /** Visible label, fallback to the i18n default when omitted. */
  label?: string;
  /** Tooltip / aria-description shown on hover. */
  hint?: string;
  /** Optional skill-type override applied right before loading the sample.
   *  Lets a "Pipeline showcase" sample auto-select the pipeline lens. */
  skillType?: SkillTypeChoice;
}

interface Props {
  lang: Lang;
  onLoad: (loaded: UploadResult) => void;
  /** Single-sample mode (legacy). Used when only one example is appropriate
   *  for the current scenario, e.g. the finance-scenario flow. */
  sampleId?: string;
  sampleLabel?: string;
  /** Multi-sample mode. When provided, the dropzone renders one button per
   *  entry instead of the single sampleId button. */
  samples?: SampleEntry[];
  skillTypeChoice?: SkillTypeChoice;
  onSkillTypeChange?: (choice: SkillTypeChoice) => void;
  uploadMode?: UploadMode;
  onUploadModeChange?: (mode: UploadMode) => void;
}

const SKILL_TYPE_OPTIONS: Array<{
  id: SkillTypeChoice;
  zh: { label: string; hint: string };
  en: { label: string; hint: string };
}> = [
  {
    id: "auto",
    zh: { label: "自动识别", hint: "默认。按子 SKILL.md 数量推断。" },
    en: { label: "Auto", hint: "Default. Inferred from child SKILL.md count." },
  },
  {
    id: "atomic",
    zh: { label: "Atomic", hint: "单一职责，一份 SKILL.md。" },
    en: { label: "Atomic", hint: "Single-purpose, one SKILL.md." },
  },
  {
    id: "pipeline",
    zh: { label: "Pipeline", hint: "主 skill 编排多个子 SKILL.md / 子 agent。" },
    en: { label: "Pipeline", hint: "Orchestrator over multiple child SKILL.md / sub-agents." },
  },
  {
    id: "composite",
    zh: { label: "Composite", hint: "多个互不耦合的工具集，主 skill 只做导航。" },
    en: { label: "Composite", hint: "Independent toolkit bundle; root only navigates." },
  },
];

export default function Uploader({
  lang,
  onLoad,
  sampleId = "pr-reviewer",
  sampleLabel,
  samples,
  skillTypeChoice = "auto",
  onSkillTypeChange,
  uploadMode = "single",
  onUploadModeChange,
}: Props) {
  const t = MESSAGES[lang];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [pasteBuf, setPasteBuf] = useState("");

  async function load(files: FileList | File[] | null) {
    if (!files || (files as FileList).length === 0) return;
    setError("");
    setBusy(true);
    try {
      const loaded = await loadFromFileList(files);
      const result = toUploadResult(loaded);
      if (uploadMode === "batch" && !Array.isArray(result)) {
        setError(
          lang === "zh"
            ? "批量模式需要上传包含多个 skill 包的文件夹或 zip（每个子目录一份 SKILL.md）。"
            : "Batch mode requires a folder or zip with multiple skill packages (one SKILL.md per package).",
        );
        return;
      }
      if (uploadMode === "single" && Array.isArray(result) && result.length > 1) {
        onLoad(result);
        return;
      }
      onLoad(result);
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setBusy(false);
    }
  }

  function loadPasted() {
    if (!pasteBuf.trim()) return;
    if (uploadMode === "batch") {
      setError(
        lang === "zh"
          ? "批量模式请使用文件夹或 zip 上传，不支持粘贴单个 SKILL.md。"
          : "Batch mode uses folder or zip upload; pasted text is not supported.",
      );
      return;
    }
    onLoad({
      rawText: pasteBuf,
      files: [{ path: "SKILL.md", size: pasteBuf.length }],
      entryFile: "SKILL.md",
      rootName: "pasted",
      packagePath: "",
    });
  }

  async function loadSample(id: string, skillType?: SkillTypeChoice) {
    if (uploadMode === "batch") {
      setError(
        lang === "zh"
          ? "批量模式下请使用「选择文件夹」上传多个 skill 包。"
          : "In batch mode, use “Folder” to upload multiple skill packages.",
      );
      return;
    }
    setError("");
    setBusy(true);
    try {
      const r = await fetch(`/api/sample/${id}`);
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.detail || j.error || `HTTP ${r.status}`);
      }
      const payload = (await r.json()) as LoadedSkill;
      // Apply the sample's preferred lens before announcing the load so the
      // first review pass picks up the right rubric (pipeline vs atomic).
      if (skillType && onSkillTypeChange) {
        onSkillTypeChange(skillType);
      }
      onLoad(payload);
    } catch (e) {
      setError((e as Error).message || String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {(onSkillTypeChange || onUploadModeChange) && (
        <section className="glass rounded-2xl p-4 space-y-4">
          {onSkillTypeChange && (
            <div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold text-brand-900">
                  {lang === "zh" ? "skill 类型" : "Skill type"}
                </h3>
                <p className="text-xs text-stone-500">
                  {lang === "zh"
                    ? "影响评估视角与 LLM 改进建议；单包内多子 skill 时优先选 pipeline。"
                    : "Sets the evaluation lens and LLM fixes; for one package with child skills, prefer pipeline."}
                </p>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {SKILL_TYPE_OPTIONS.map((opt) => {
                  const active = skillTypeChoice === opt.id;
                  const label = lang === "zh" ? opt.zh : opt.en;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSkillTypeChange(opt.id)}
                      className={[
                        "rounded-xl px-3 py-2 text-left ring-1 transition cursor-pointer min-w-[7.5rem]",
                        active
                          ? "bg-brand-500 text-white ring-brand-500 shadow-sm"
                          : "bg-white/70 text-brand-800 ring-brand-100 hover:bg-white hover:ring-brand-200",
                      ].join(" ")}
                      aria-pressed={active}
                    >
                      <div className="text-sm font-semibold">{label.label}</div>
                      <div className={["text-[11px] leading-snug mt-0.5", active ? "text-white/85" : "text-stone-500"].join(" ")}>
                        {label.hint}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {onUploadModeChange && (
            <div className="border-t border-brand-100/80 pt-4">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold text-brand-900">
                  {lang === "zh" ? "上传模式" : "Upload mode"}
                </h3>
                <p className="text-xs text-stone-500">
                  {lang === "zh"
                    ? "与 skill 类型并列；批量模式用于多个独立 skill 包及跨包汇总统计。"
                    : "Alongside skill type; batch mode is for multiple packages and cross-package stats."}
                </p>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onUploadModeChange("single")}
                  className={[
                    "rounded-xl px-3 py-2 text-left ring-1 transition cursor-pointer min-w-[7.5rem]",
                    uploadMode === "single"
                      ? "bg-brand-500 text-white ring-brand-500 shadow-sm"
                      : "bg-white/70 text-brand-800 ring-brand-100 hover:bg-white hover:ring-brand-200",
                  ].join(" ")}
                  aria-pressed={uploadMode === "single"}
                >
                  <div className="text-sm font-semibold">
                    {lang === "zh" ? "单个 skill" : "Single skill"}
                  </div>
                  <div className={["text-[11px] leading-snug mt-0.5", uploadMode === "single" ? "text-white/85" : "text-stone-500"].join(" ")}>
                    {lang === "zh" ? "一份 SKILL.md 或单个 skill 包。" : "One SKILL.md or a single skill package."}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onUploadModeChange("batch")}
                  className={[
                    "rounded-xl px-3 py-2 text-left ring-1 transition cursor-pointer min-w-[7.5rem]",
                    uploadMode === "batch"
                      ? "bg-violet-600 text-white ring-violet-600 shadow-sm"
                      : "bg-white/70 text-violet-900 ring-violet-100 hover:bg-white hover:ring-violet-200",
                  ].join(" ")}
                  aria-pressed={uploadMode === "batch"}
                >
                  <div className="text-sm font-semibold">
                    {lang === "zh" ? "批量模式" : "Batch mode"}
                  </div>
                  <div className={["text-[11px] leading-snug mt-0.5", uploadMode === "batch" ? "text-white/85" : "text-stone-500"].join(" ")}>
                    {lang === "zh"
                      ? "文件夹 / zip 内含多个 skill 包，支持切换与汇总统计。"
                      : "Folder or zip with multiple packages; switch skills and view aggregate stats."}
                  </div>
                </button>
              </div>
            </div>
          )}
        </section>
      )}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const items = e.dataTransfer.files;
          if (items?.length) load(items);
        }}
        className={[
          "glass rounded-2xl p-10 text-center transition",
          "border border-dashed border-brand-200 hover:border-brand-500/70",
          dragOver ? "ring-2 ring-brand-500 border-brand-500/60" : "",
          busy ? "opacity-60 pointer-events-none" : "",
        ].join(" ")}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.markdown,.txt,.yaml,.yml,.zip"
          className="hidden"
          onChange={(e) => load(e.target.files)}
        />
        <input
          ref={dirInputRef}
          type="file"
          {...({ webkitdirectory: "true", directory: "true" } as Record<string, string>)}
          multiple
          className="hidden"
          onChange={(e) => load(e.target.files)}
        />

        <div className="text-lg font-medium">
          {busy
            ? (lang === "zh" ? "解析中…" : "Parsing…")
            : dragOver
              ? t.dropFile
              : uploadMode === "batch"
                ? (lang === "zh"
                  ? "拖入含多个 skill 包的文件夹或 zip"
                  : "Drop a folder or zip with multiple skill packages")
                : t.uploadHint}
        </div>
        {uploadMode === "batch" && (
          <p className="mt-2 text-xs text-violet-700/90 max-w-lg mx-auto">
            {lang === "zh"
              ? "每个子目录需有且仅有一份 SKILL.md；完成后可对每个 skill 深度评测并查看跨包汇总。"
              : "Each subfolder needs exactly one SKILL.md; run deep review per skill, then see cross-package stats."}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2 justify-center">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="rounded-full bg-brand-500 hover:bg-brand-600 text-white px-4 py-1.5 text-sm"
          >
            {lang === "zh" ? "选择 SKILL.md / .zip" : "SKILL.md / .zip"}
          </button>
          <button
            onClick={() => dirInputRef.current?.click()}
            className="rounded-full border border-brand-200 hover:bg-brand-50 px-4 py-1.5 text-sm text-brand-700"
          >
            {lang === "zh" ? "选择文件夹" : "Folder"}
          </button>
          {samples && samples.length > 0 ? (
            samples.map((s) => (
              <button
                key={s.id}
                onClick={() => loadSample(s.id, s.skillType)}
                title={s.hint}
                className="rounded-full border border-brand-200 hover:bg-brand-50 px-4 py-1.5 text-sm text-brand-700"
              >
                {s.label ?? t.sampleLabel}
              </button>
            ))
          ) : (
            <button
              onClick={() => loadSample(sampleId)}
              className="rounded-full border border-brand-200 hover:bg-brand-50 px-4 py-1.5 text-sm text-brand-700"
            >
              {sampleLabel ?? t.sampleLabel}
            </button>
          )}
        </div>
        {error && (
          <div className="mt-4 text-sm text-rose-600 bg-rose-50 ring-1 ring-rose-200 rounded-lg px-3 py-2 inline-block">
            {error}
          </div>
        )}
      </div>

      <details className="glass rounded-2xl p-4">
        <summary className="cursor-pointer text-sm text-stone-600">{t.pasteHint}</summary>
        <div className="mt-3 space-y-2">
          <textarea
            value={pasteBuf}
            onChange={(e) => setPasteBuf(e.target.value)}
            rows={8}
            placeholder={"---\nname: my-skill\ndescription: ...\n---"}
            className="w-full rounded-lg border border-brand-100 bg-white/80 p-3 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-brand-200"
          />
          <button
            onClick={loadPasted}
            className="rounded-lg bg-brand-500 hover:bg-brand-600 text-white px-4 py-2 text-sm"
          >
            {t.pasteCta}
          </button>
        </div>
      </details>
    </div>
  );
}
