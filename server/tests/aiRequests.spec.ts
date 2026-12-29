import OpenAI from "openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIAnalyzer, type ValuationInput } from "../analyzer";
import { classifyAIError, logAIError, publicAIReason } from "../aiErrors";
import { DEFAULT_MODEL_CONFIG, loadModelConfig, type AIModelConfig } from "../aiModels";

/**
 * These tests run the real OpenAI SDK against a stubbed fetch, so they check
 * the HTTP body that would be sent and the errors the SDK really throws.
 * No network request is made.
 */

const IMAGE = Buffer.from("synthetic-image");
const VALUATION_INPUT: ValuationInput = {
  images: [IMAGE],
  name: "Mug",
  description: "",
  category: "Kitchen",
  identificationNotes: null,
};
const IDENTIFIED = { name: "Mug", confidence: 0.9 };
const NONMARKETABLE = { status: "nonmarketable", marketability: "nonmarketable" };

function completion(content: object): Response {
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }] });
}

function upstreamError(status: number, error: object): Response {
  return Response.json({ error }, { status, headers: { "x-request-id": "req_test", "openai-organization": "header-org" } });
}

function setup(respond: () => Response | Promise<Response>, models: AIModelConfig = DEFAULT_MODEL_CONFIG) {
  type Body = { model: string; messages: Array<{ content: Array<{ image_url?: object }> }> };
  const requests: Array<{ url: string; body: Body }> = [];
  const client = new OpenAI({
    apiKey: "test-key",
    baseURL: "https://openai.invalid/v1",
    maxRetries: 0,
    fetch: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return respond();
    },
  });
  return { analyzer: new OpenAIAnalyzer(client, client, models), requests };
}

async function failure(respond: () => Response | Promise<Response>): Promise<unknown> {
  return setup(respond).analyzer.identify([IMAGE]).then(
    () => { throw new Error("expected a failure"); },
    (error: unknown) => error
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HTTP request sent to OpenAI", () => {
  it.each([
    ["identify", "gpt-6.1-terra"],
    ["estimateValue", "gpt-6-luna"],
  ] as const)("%s sends a %s vision request by default", async (action, model) => {
    const { analyzer, requests } = setup(() => completion(action === "identify" ? IDENTIFIED : NONMARKETABLE));

    const result = await (action === "identify" ? analyzer.identify([IMAGE]) : analyzer.estimateValue(VALUATION_INPUT));

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://openai.invalid/v1/chat/completions");
    expect(requests[0].body).toEqual({
      model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:image/jpeg;base64,${IMAGE.toString("base64")}`, detail: "high" },
            },
            { type: "text", text: expect.stringContaining("Return JSON") },
          ],
        },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: 2000,
      reasoning_effort: "none",
      temperature: 0,
      seed: 42,
    });
    expect(result.model).toBe(model);
  });

  it("omits temperature and reserves reasoning tokens when reasoning is on", async () => {
    const { analyzer, requests } = setup(() => completion(IDENTIFIED), { ...DEFAULT_MODEL_CONFIG, reasoningEffort: "low" });

    await analyzer.identify([IMAGE]);

    expect(requests[0].body).toMatchObject({ reasoning_effort: "low", max_completion_tokens: 25000 });
    expect(requests[0].body).not.toHaveProperty("temperature");
  });

  it("sends a low-confidence item to the fallback only when one is configured", async () => {
    const unsure = () => completion({ name: "Jar", confidence: 0.1 });
    const off = setup(unsure);
    const on = setup(unsure, { ...DEFAULT_MODEL_CONFIG, identify: "gpt-6-luna", identifyFallback: "gpt-6.1-terra" });

    await off.analyzer.identify([IMAGE]);
    await on.analyzer.identify([IMAGE]);

    expect(off.requests.map(({ body }) => body.model)).toEqual(["gpt-6.1-terra"]);
    expect(on.requests.map(({ body }) => body.model)).toEqual(["gpt-6-luna", "gpt-6.1-terra"]);
  });

  it("does not send GPT-6 parameters to the GPT-4o comparison baseline", async () => {
    const { analyzer, requests } = setup(() => completion(NONMARKETABLE), { ...DEFAULT_MODEL_CONFIG, valuation: "gpt-4o" });

    await analyzer.estimateValue(VALUATION_INPUT);

    expect(requests[0].body.model).toBe("gpt-4o");
    expect(requests[0].body).not.toHaveProperty("reasoning_effort");
    expect(requests[0].body.messages[0].content[0].image_url).not.toHaveProperty("detail");
  });
});

describe("loadModelConfig", () => {
  it("defaults to Terra for identification and Luna for valuation with no fallback, treating blanks as unset", () => {
    const expected = { identify: "gpt-6.1-terra", valuation: "gpt-6-luna", identifyFallback: null, reasoningEffort: "none" };
    expect(loadModelConfig({})).toEqual(expected);
    expect(loadModelConfig({ AI_IDENTIFY_MODEL: " ", AI_IDENTIFY_FALLBACK_MODEL: "" })).toEqual(expected);
  });

  it("reads each setting independently", () => {
    expect(
      loadModelConfig({
        AI_IDENTIFY_MODEL: "gpt-4o-mini",
        AI_VALUATION_MODEL: "gpt-6.1-terra",
        AI_IDENTIFY_FALLBACK_MODEL: "gpt-6.1-terra",
        AI_REASONING_EFFORT: "low",
      })
    ).toEqual({ identify: "gpt-4o-mini", valuation: "gpt-6.1-terra", identifyFallback: "gpt-6.1-terra", reasoningEffort: "low" });
  });

  it.each(["AI_IDENTIFY_MODEL", "AI_VALUATION_MODEL", "AI_IDENTIFY_FALLBACK_MODEL", "AI_REASONING_EFFORT"])(
    "rejects an unsupported %s at start-up",
    (name) => {
      expect(() => loadModelConfig({ [name]: "gpt-6-lunar" })).toThrow(`Invalid ${name}`);
      expect(() => loadModelConfig({ [name]: "constructor" })).toThrow(`Invalid ${name}`);
    }
  );
});

describe("AI failure classification", () => {
  it.each([
    [429, { code: "insufficient_quota" }, "billing"],
    [429, { code: "credit_balance_exhausted", type: "insufficient_quota" }, "billing"],
    [429, { code: "project_spend_limit_exceeded" }, "billing"],
    [429, { code: "rate_limit_exceeded" }, "busy"],
    [503, { code: "server_is_overloaded" }, "busy"],
    [404, { code: "model_not_found" }, "model_unavailable"],
    [403, { code: "model_not_found" }, "model_unavailable"],
    [401, { code: "invalid_api_key" }, "credentials"],
    [400, { code: "unsupported_parameter", param: "max_tokens" }, "request_rejected"],
  ])("maps HTTP %i %o to %s", async (status, error, kind) => {
    const thrown = await failure(() => upstreamError(status, { message: "upstream detail", ...error }));

    expect(classifyAIError(thrown)).toBe(kind);
    expect(publicAIReason(thrown)).toBeTruthy();
    expect(publicAIReason(thrown)).not.toContain("upstream detail");
  });

  it("maps a network failure to unreachable", async () => {
    const thrown = await failure(() => Promise.reject(new TypeError("fetch failed")));

    expect(classifyAIError(thrown)).toBe("unreachable");
  });

  it("does not blame OpenAI for storage errors or bad model output", async () => {
    expect(publicAIReason(Object.assign(new Error("ENOENT"), { code: "ENOENT", status: 404 }))).toBeNull();
    expect(publicAIReason(await failure(() => completion([])))).toBeNull();
  });

  it("logs status, code, and model without keys, accounts, headers, or photos", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const thrown = await failure(() =>
      upstreamError(429, {
        message: "Key sk-proj-abcdef123456 in org-AbCdEf123456 (owner@example.com) sent data:image/jpeg;base64,AAAABBBB",
        code: "insufficient_quota",
        type: "insufficient_quota",
      })
    );

    logAIError("Identify failed:", thrown);

    expect(log).toHaveBeenCalledTimes(1);
    const [context, line] = log.mock.calls[0];
    expect(context).toBe("Identify failed:");
    expect(JSON.parse(line)).toMatchObject({
      kind: "billing",
      model: "gpt-6.1-terra",
      status: 429,
      code: "insufficient_quota",
      requestId: "req_test",
    });
    expect(line).not.toMatch(/abcdef123456|AbCdEf123456|owner@|AAAABBBB|header-org/);
  });
});
