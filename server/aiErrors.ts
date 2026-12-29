/**
 * Classify AI failures into fixed, user-safe messages and sanitized log lines.
 * Upstream text, headers, and account identifiers never reach the client.
 */

import { APIConnectionError } from "openai";

export type AIFailureKind =
  | "billing"
  | "model_unavailable"
  | "credentials"
  | "busy"
  | "request_rejected"
  | "unreachable"
  | "other";

const BILLING_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "billing_hard_limit_reached",
  "billing_not_active",
]);

const MESSAGES: Record<AIFailureKind, string | null> = {
  billing: "The OpenAI account has no available credit or has reached a spending limit.",
  model_unavailable: "The configured AI model is not available to this OpenAI project.",
  credentials: "OpenAI rejected the app's credentials or access.",
  busy: "OpenAI is busy or limiting requests. Wait a minute before trying again.",
  request_rejected: "OpenAI rejected the request format or a photo.",
  unreachable: "OpenAI could not be reached.",
  other: null,
};

interface UpstreamFields {
  name?: unknown;
  message?: unknown;
  status?: unknown;
  code?: unknown;
  type?: unknown;
  param?: unknown;
  requestID?: unknown;
  aiModel?: unknown;
  stack?: unknown;
}

function fields(error: unknown): UpstreamFields {
  return error && typeof error === "object" ? (error as UpstreamFields) : {};
}

/** Record which model a failed request used, for the log line */
export function tagModel(error: unknown, model: string): void {
  if (error instanceof Error) {
    (error as Error & UpstreamFields).aiModel = model;
  }
}

export function classifyAIError(error: unknown): AIFailureKind {
  const { status, code, type, aiModel } = fields(error);
  // Only failures of a model request count; a storage or database error is "other"
  if (typeof aiModel !== "string") {
    return "other";
  }
  if (BILLING_CODES.has(String(code)) || type === "insufficient_quota") {
    return "billing";
  }
  if (code === "model_not_found" || status === 404) {
    return "model_unavailable";
  }
  if (status === 401 || status === 403) {
    return "credentials";
  }
  if (status === 429 || (typeof status === "number" && status >= 500)) {
    return "busy";
  }
  if (typeof status === "number" && status >= 400) {
    return "request_rejected";
  }
  // The SDK's connection and timeout errors have no status, and their name is "Error"
  if (error instanceof APIConnectionError) {
    return "unreachable";
  }
  return "other";
}

/** A fixed explanation safe to show the user, or null when there is none */
export function publicAIReason(error: unknown): string | null {
  return MESSAGES[classifyAIError(error)];
}

const REDACTIONS: Array<[RegExp, string]> = [
  [/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*/gi, "[image]"],
  [/sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_*-]{6,}/g, "[key]"],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "[key]"],
  [/\b(?:org|proj)[-_][A-Za-z0-9]{6,}/g, "[account]"],
  [/[^\s@"'<>]+@[^\s@"'<>]+\.[A-Za-z]{2,}/g, "[email]"],
];

export function sanitizeAIText(text: string, maxLength = 300): string {
  return REDACTIONS.reduce((result, [pattern, label]) => result.replace(pattern, label), text).slice(
    0,
    maxLength
  );
}

/** Log what is needed to diagnose a failure, without headers, keys, or photo data */
export function logAIError(context: string, error: unknown): void {
  const { name, message, status, code, type, param, requestID, aiModel, stack } = fields(error);
  const kind = classifyAIError(error);
  console.error(
    context,
    JSON.stringify({
      kind,
      model: aiModel,
      status,
      code: code ?? undefined,
      type: type ?? undefined,
      param: param ?? undefined,
      requestId: requestID ?? undefined,
      name,
      message: sanitizeAIText(String(message ?? error)),
      stack: kind === "other" && typeof stack === "string" ? sanitizeAIText(stack, 1500) : undefined,
    })
  );
}
