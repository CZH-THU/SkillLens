import type { ScoreReport, PillarResult, DimensionResult } from "@/lib/rubric/types";
import type { FinanceExpertReport } from "@/lib/domain/finance-score";

export interface NumericStats {
  count: number;
  mean: number;
  max: number;
  min: number;
  median: number;
  variance: number;
  stdDev: number;
}

export interface MetricValuePoint {
  key: string;
  label: string;
  value: number;
}

export interface MetricBatchStats {
  id: string;
  nameZh: string;
  nameEn: string;
  stats: NumericStats | null;
  values: MetricValuePoint[];
}

export interface BatchSkillScoreEntry {
  key: string;
  label: string;
  report: ScoreReport;
  llmComplete: boolean;
  financeReport?: FinanceExpertReport | null;
}

export interface BatchAggregateStats {
  completedCount: number;
  totalCount: number;
  total: NumericStats | null;
  totalValues: MetricValuePoint[];
  pillars: MetricBatchStats[];
  dimensions: MetricBatchStats[];
  financeTotal: NumericStats | null;
  financeTotalValues: MetricValuePoint[];
  financePillars: MetricBatchStats[];
}

export function computeNumericStats(values: number[]): NumericStats | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const count = values.length;
  const mean = values.reduce((sum, v) => sum + v, 0) / count;
  const min = sorted[0]!;
  const max = sorted[count - 1]!;
  const median =
    count % 2 === 1
      ? sorted[Math.floor(count / 2)]!
      : (sorted[count / 2 - 1]! + sorted[count / 2]!) / 2;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / count;
  return {
    count,
    mean,
    max,
    min,
    median,
    variance,
    stdDev: Math.sqrt(variance),
  };
}

export function pillarPercent(pillar: PillarResult): number | null {
  if (pillar.weight <= 0) return null;
  return (pillar.score / pillar.weight) * 100;
}

export function dimensionPercent(dimension: DimensionResult): number | null {
  if (dimension.notApplicable || dimension.score == null) return null;
  const weight = dimension.originalWeight ?? dimension.weight;
  if (weight <= 0) return null;
  return (dimension.score / weight) * 100;
}

function collectMetricStats(
  entries: BatchSkillScoreEntry[],
  pickValues: (entry: BatchSkillScoreEntry) => MetricValuePoint | null,
  meta: { id: string; nameZh: string; nameEn: string },
): MetricBatchStats {
  const values: MetricValuePoint[] = [];
  for (const entry of entries) {
    const point = pickValues(entry);
    if (point) values.push(point);
  }
  return {
    ...meta,
    values,
    stats: computeNumericStats(values.map((v) => v.value)),
  };
}

export function computeBatchAggregateStats(
  entries: BatchSkillScoreEntry[],
): BatchAggregateStats {
  const completed = entries.filter((e) => e.llmComplete);
  const completedCount = completed.length;
  const totalCount = entries.length;

  const totalValues: MetricValuePoint[] = completed.map((e) => ({
    key: e.key,
    label: e.label,
    value: e.report.total,
  }));

  const pillarMeta = new Map<string, { nameZh: string; nameEn: string }>();
  for (const entry of completed) {
    for (const pillar of entry.report.pillars) {
      if (!pillarMeta.has(pillar.id)) {
        pillarMeta.set(pillar.id, { nameZh: pillar.name_zh, nameEn: pillar.name_en });
      }
    }
  }

  const pillars: MetricBatchStats[] = [...pillarMeta.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, names]) =>
      collectMetricStats(
        completed,
        (entry) => {
          const pillar = entry.report.pillars.find((p) => p.id === id);
          if (!pillar) return null;
          const pct = pillarPercent(pillar);
          if (pct == null) return null;
          return { key: entry.key, label: entry.label, value: pct };
        },
        { id, nameZh: names.nameZh, nameEn: names.nameEn },
      ),
    );

  const dimensionMeta = new Map<string, { nameZh: string; nameEn: string }>();
  for (const entry of completed) {
    for (const pillar of entry.report.pillars) {
      for (const dimension of pillar.dimensions) {
        if (!dimensionMeta.has(dimension.id)) {
          dimensionMeta.set(dimension.id, {
            nameZh: dimension.name_zh,
            nameEn: dimension.name_en,
          });
        }
      }
    }
  }

  const dimensions: MetricBatchStats[] = [...dimensionMeta.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, names]) =>
      collectMetricStats(
        completed,
        (entry) => {
          for (const pillar of entry.report.pillars) {
            const dimension = pillar.dimensions.find((d) => d.id === id);
            if (!dimension) continue;
            const pct = dimensionPercent(dimension);
            if (pct == null) continue;
            return { key: entry.key, label: entry.label, value: pct };
          }
          return null;
        },
        { id, nameZh: names.nameZh, nameEn: names.nameEn },
      ),
    );

  const financeCompleted = completed.filter((e) => e.financeReport?.llmComplete);
  const financeTotalValues: MetricValuePoint[] = financeCompleted.map((e) => ({
    key: e.key,
    label: e.label,
    value: e.financeReport!.score,
  }));

  const financePillarMeta = new Map<string, { nameZh: string; nameEn: string }>();
  for (const entry of financeCompleted) {
    for (const pillar of entry.financeReport!.pillars) {
      if (!financePillarMeta.has(pillar.id)) {
        financePillarMeta.set(pillar.id, { nameZh: pillar.name_zh, nameEn: pillar.name_en });
      }
    }
  }

  const financePillars: MetricBatchStats[] = [...financePillarMeta.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, names]) =>
      collectMetricStats(
        financeCompleted,
        (entry) => {
          const pillar = entry.financeReport!.pillars.find((p) => p.id === id);
          if (!pillar || pillar.weight <= 0) return null;
          return {
            key: entry.key,
            label: entry.label,
            value: (pillar.score / pillar.weight) * 100,
          };
        },
        { id, nameZh: names.nameZh, nameEn: names.nameEn },
      ),
    );

  return {
    completedCount,
    totalCount,
    total: computeNumericStats(totalValues.map((v) => v.value)),
    totalValues,
    pillars,
    dimensions,
    financeTotal: computeNumericStats(financeTotalValues.map((v) => v.value)),
    financeTotalValues,
    financePillars,
  };
}

export function roundStat(n: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
