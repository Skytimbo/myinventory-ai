/**
 * AI model selection and per-model request settings.
 *
 * Models differ in which Chat Completions parameters they accept, so only
 * models listed here can be configured; anything else fails at start-up.
 * Parameters checked against developers.openai.com on 2026-12-28.
 */

import type OpenAI from "openai";

type ChatParams = OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming;

/**
 * "gpt-6": reasoning models. `max_tokens` is replaced by
 * `max_completion_tokens` (which also covers reasoning tokens), and
 * `temperature` is only accepted when reasoning effort is "none".
 * "gpt-4o": retired by OpenAI on 2027-01-14. Kept only as the baseline for the
 * comparison in docs/AI-MODEL-COMPARISON.md; remove after that date.
 */
const SUPPORTED_MODELS: Record<string, "gpt-6" | "gpt-4o"> = {
  "gpt-6-luna": "gpt-6",
  "gpt-6.1-terra": "gpt-6",
  "gpt-4o": "gpt-4o",
  "gpt-4o-mini": "gpt-4o",
};

/** Efforts both GPT-6 models accept in Chat Completions ("max" may be rejected there) */
const REASONING_EFFORTS = ["none", "low", "medium", "high", "xhigh"] as const;
export type AIReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface AIModelConfig {
  /** First (and by default only) model for identification */
  identify: string;
  valuation: string;
  /** Retries low-confidence identifications; null (the default) disables it */
  identifyFallback: string | null;
  /** Applies to GPT-6 models only */
  reasoningEffort: AIReasoningEffort;
}

/** Chosen from the comparison in docs/AI-MODEL-COMPARISON.md */
export const DEFAULT_MODEL_CONFIG: AIModelConfig = {
  identify: "gpt-6.1-terra",
  valuation: "gpt-6-luna",
  identifyFallback: null,
  reasoningEffort: "none",
};

/** Read model settings; blank values mean "use the default" */
export function loadModelConfig(env: NodeJS.ProcessEnv): AIModelConfig {
  const model = (name: string): string | null => {
    const value = env[name]?.trim();
    if (!value) {
      return null;
    }
    if (!Object.hasOwn(SUPPORTED_MODELS, value)) {
      throw new Error(
        `Invalid ${name}: "${value}". Use one of: ${Object.keys(SUPPORTED_MODELS).join(", ")}.`
      );
    }
    return value;
  };

  const effort = env.AI_REASONING_EFFORT?.trim() || DEFAULT_MODEL_CONFIG.reasoningEffort;
  if (!(REASONING_EFFORTS as readonly string[]).includes(effort)) {
    throw new Error(
      `Invalid AI_REASONING_EFFORT: "${effort}". Use one of: ${REASONING_EFFORTS.join(", ")}.`
    );
  }

  return {
    identify: model("AI_IDENTIFY_MODEL") ?? DEFAULT_MODEL_CONFIG.identify,
    valuation: model("AI_VALUATION_MODEL") ?? DEFAULT_MODEL_CONFIG.valuation,
    identifyFallback: model("AI_IDENTIFY_FALLBACK_MODEL"),
    reasoningEffort: effort as AIReasoningEffort,
  };
}

/** Build the JSON-mode vision request for a model */
export function buildVisionRequest(
  model: string,
  imageUrls: string[],
  prompt: string,
  reasoningEffort: AIReasoningEffort,
  maxOutputTokens = 2_000
): ChatParams {
  const isGpt6 = SUPPORTED_MODELS[model] === "gpt-6";
  const reasons = isGpt6 && reasoningEffort !== "none";

  return {
    model,
    messages: [
      {
        role: "user",
        content: [
          ...imageUrls.map((url) => ({
            type: "image_url" as const,
            // GPT-6 "auto" can mean "original", which rejects photos over about
            // 30 megapixels. "high" resizes them and bounds the token cost.
            image_url: isGpt6 ? { url, detail: "high" as const } : { url },
          })),
          { type: "text" as const, text: prompt },
        ],
      },
    ],
    response_format: { type: "json_object" },
    // Reasoning tokens count toward the limit; OpenAI suggests reserving 25,000
    max_completion_tokens: reasons ? 25_000 : maxOutputTokens,
    // The installed SDK's types predate "none"; the value is sent unchanged
    ...(isGpt6 ? { reasoning_effort: reasoningEffort as ChatParams["reasoning_effort"] } : {}),
    ...(reasons ? {} : { temperature: 0 }),
    seed: 42,
  };
}
