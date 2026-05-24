import { RUBRIC } from "@/lib/rubric/rubric";
import type { Lang } from "@/lib/i18n/messages";
import {
  type BatchSkillScoreEntry,
  computeBatchAggregateStats,
  dimensionPercent,
  pillarPercent,
  roundStat,
} from "@/lib/scoring/batch-stats";

function escapeCsv(value: string | number | null | undefined): string {
  const s = value == null ? "" : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function row(cells: Array<string | number | null | undefined>): string {
  return cells.map(escapeCsv).join(",");
}

export function buildBatchScoresCsv(
  entries: BatchSkillScoreEntry[],
  lang: Lang,
  opts: { includeFinance: boolean } = { includeFinance: false },
): string {
  const zh = lang === "zh";
  const completed = entries.filter((e) => e.llmComplete);
  const stats = computeBatchAggregateStats(entries);

  const pillarIds = RUBRIC.pillars.map((p) => p.id);
  const dimensionIds = RUBRIC.pillars.flatMap((p) => p.dimensions.map((d) => d.id));

  const header: string[] = [
    zh ? "skill" : "skill",
    zh ? "路径" : "path",
    zh ? "深度评测" : "deep_review",
    zh ? "总分" : "total",
    zh ? "等级" : "grade",
  ];

  for (const p of RUBRIC.pillars) {
    header.push(zh ? `支柱_${p.name_zh}` : `pillar_${p.name_en}`);
  }
  for (const p of RUBRIC.pillars) {
    for (const d of p.dimensions) {
      header.push(zh ? `维度_${d.name_zh}` : `dim_${d.name_en}`);
    }
  }
  if (opts.includeFinance) {
    header.push(zh ? "金融专家总分" : "finance_total");
  }

  const lines: string[] = [row(header)];

  for (const entry of entries) {
    const status = entry.llmComplete
      ? zh ? "完成" : "done"
      : zh ? "未完成" : "pending";
    const cells: Array<string | number | null> = [
      entry.label,
      entry.key,
      status,
      entry.llmComplete ? roundStat(entry.report.total, 2) : "",
      entry.llmComplete ? entry.report.grade : "",
    ];

    for (const pid of pillarIds) {
      const pillar = entry.report.pillars.find((p) => p.id === pid);
      const pct = pillar ? pillarPercent(pillar) : null;
      cells.push(pct != null && entry.llmComplete ? roundStat(pct, 1) : "");
    }

    for (const did of dimensionIds) {
      let pct: number | null = null;
      for (const pillar of entry.report.pillars) {
        const dim = pillar.dimensions.find((d) => d.id === did);
        if (dim) {
          pct = dimensionPercent(dim);
          break;
        }
      }
      cells.push(pct != null && entry.llmComplete ? roundStat(pct, 1) : "");
    }

    if (opts.includeFinance) {
      cells.push(
        entry.financeReport?.llmComplete ? roundStat(entry.financeReport.score, 2) : "",
      );
    }

    lines.push(row(cells));
  }

  lines.push("");
  lines.push(row([zh ? "汇总统计（已完成深度评测）" : "Aggregate (deep review completed)"]));
  lines.push(row([
    zh ? "指标" : "metric",
    zh ? "平均" : "mean",
    zh ? "最高" : "max",
    zh ? "最低" : "min",
    zh ? "方差" : "variance",
    zh ? "中位数" : "median",
    "n",
  ]));

  const pushStatRow = (name: string, s: typeof stats.total) => {
    if (!s) return;
    lines.push(row([
      name,
      roundStat(s.mean, 2),
      roundStat(s.max, 2),
      roundStat(s.min, 2),
      roundStat(s.variance, 4),
      roundStat(s.median, 2),
      s.count,
    ]));
  };

  pushStatRow(zh ? "总分" : "total", stats.total);
  for (const p of stats.pillars) {
    if (p.stats) {
      pushStatRow(zh ? p.nameZh : p.nameEn, p.stats);
    }
  }
  for (const d of stats.dimensions) {
    if (d.stats) {
      pushStatRow(zh ? d.nameZh : d.nameEn, d.stats);
    }
  }
  if (opts.includeFinance && stats.financeTotal) {
    pushStatRow(zh ? "金融专家总分" : "finance_total", stats.financeTotal);
  }

  lines.push("");
  lines.push(row([
    zh ? `已完成 ${completed.length}/${entries.length}` : `completed ${completed.length}/${entries.length}`,
  ]));

  return "\uFEFF" + lines.join("\r\n");
}

export function downloadBatchScoresCsv(
  entries: BatchSkillScoreEntry[],
  lang: Lang,
  filename: string,
  opts?: { includeFinance?: boolean },
): void {
  const csv = buildBatchScoresCsv(entries, lang, {
    includeFinance: opts?.includeFinance ?? false,
  });
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filename}-batch-scores.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
