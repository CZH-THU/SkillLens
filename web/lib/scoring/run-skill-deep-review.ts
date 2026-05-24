import type { CanonicalSkill } from "@/lib/spec/canonical";
import type { CheckResult, Rubric, ValueType } from "@/lib/rubric/types";
import type { LlmReviewResponse } from "@/lib/llm/types";
import type { MarketSurveyResult } from "@/lib/market/types";
import type { FinanceScenarioId } from "@/lib/domain/finance";
import type { SkillType } from "@/lib/llm/types";
import { fetchMarketSurvey } from "@/lib/market/client";
import { isMarketSurvey } from "@/lib/market/types";
import { runLlmReview } from "@/lib/scoring/llm-client";

export type LlmErrorReason =
  | "provider_no_balance"
  | "provider_auth"
  | "provider_rate_limited"
  | "provider_timeout"
  | "provider_network"
  | "rate_limited"
  | "llm_browser_required"
  | "llm_failed"
  | "unknown";

export type DeepReviewOk = {
  ok: true;
  llmResults: Map<string, CheckResult>;
  llmMeta: { valueType?: ValueType; reason?: string };
  response: LlmReviewResponse;
  marketSurvey: MarketSurveyResult | null;
};

export type DeepReviewErr = {
  ok: false;
  message: string;
  reason: LlmErrorReason;
  httpStatus?: number;
  marketSurvey: MarketSurveyResult | null;
};

export type DeepReviewAborted = { aborted: true };

export type DeepReviewResult = DeepReviewOk | DeepReviewErr | DeepReviewAborted;

export function isAbortError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === "AbortError") return true;
  return e instanceof Error && e.name === "AbortError";
}

export function parseLlmError(e: unknown): DeepReviewErr {
  const msg = (e as Error).message || "unknown";
  const m = msg.match(/^(\d+)::([a-z_]+)::(.*)$/s);
  const httpStatus = m ? Number(m[1]) : undefined;
  const reason = (m?.[2] as LlmErrorReason | undefined) ??
    (httpStatus === 429 ? "rate_limited" : "unknown");
  return {
    ok: false,
    message: m?.[3] ?? msg,
    reason,
    httpStatus,
    marketSurvey: null,
  };
}

export async function runSkillDeepReview(
  skill: CanonicalSkill,
  rubric: Rubric,
  opts: {
    signal?: AbortSignal;
    lang: "zh" | "en";
    reviewMode: "general" | "finance";
    financeScenario: FinanceScenarioId;
    skillType: SkillType | "auto";
  },
): Promise<DeepReviewResult> {
  let marketSurvey: MarketSurveyResult | null = null;
  try {
    const survey = await fetchMarketSurvey(
      {
        name: typeof skill.meta.name === "string" ? skill.meta.name : undefined,
        description: typeof skill.meta.description === "string" ? skill.meta.description : undefined,
        tags: Array.isArray(skill.meta.tags) ? (skill.meta.tags as string[]) : undefined,
        body: skill.body,
      },
      { signal: opts.signal },
    ).catch((e) => {
      if (isAbortError(e)) throw e;
      return { error: "network" as const, detail: (e as Error).message };
    });
    marketSurvey = survey;

    const surveyForLlm = isMarketSurvey(survey) && survey.repos.length > 0 ? survey : undefined;
    const { response, results } = await runLlmReview(skill, rubric, {
      signal: opts.signal,
      marketSurvey: surveyForLlm,
      lang: opts.lang,
      expertReview: opts.reviewMode === "finance"
        ? { domain: "finance", scenario: opts.financeScenario }
        : undefined,
      skillType: opts.skillType,
    });

    return {
      ok: true,
      llmResults: results,
      llmMeta: {
        valueType: response.meta?.value_type,
        reason: response.meta?.value_type_reason,
      },
      response,
      marketSurvey,
    };
  } catch (e) {
    if (isAbortError(e)) return { aborted: true };
    const err = parseLlmError(e);
    return { ...err, marketSurvey };
  }
}
