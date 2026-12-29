import path from "path";
import OpenAI from "openai";
import { loadModelConfig } from "../server/aiModels";
import {
  loadOpenAIConfig,
  parseArgs,
  redactSecrets,
  resolveOutDir,
  runEvaluation,
  writeResults,
} from "./ai-eval-lib";

/**
 * Manual Identify / Estimate Value evaluation against real photos.
 *
 * Usage:
 *   pnpm ai:eval <photos-dir> [--out [dir]] [--identify-only] [--mock] [--max-cost=USD]
 *
 * <photos-dir> contains one subdirectory per item, each holding 1-4 photos
 * (.jpg/.jpeg/.png/.webp) of that item. An optional expected-status.txt holds
 * the expected valuation status (estimated, nonmarketable, or
 * insufficient_information).
 *
 * OpenAI settings come from the shell environment only (OPENAI_API_KEY,
 * OPENAI_PROJECT_ID, OPENAI_BASE_URL, and the AI_* model settings in
 * server/aiModels.ts); .env is not loaded. With --out, a
 * redacted results.json (raw responses, parsed results, errors) is written
 * under ai-eval-results/ (gitignored) by default.
 *
 * --max-cost stops the run before any request that could exceed the limit.
 * Requests are never retried, so each recorded call is one HTTP request.
 *
 * Exits 1 if any item failed or mismatched its expected status.
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = args.mock ? null : loadOpenAIConfig(process.env);
  const models = loadModelConfig(process.env);
  const secrets = config ? [config.apiKey] : [];
  const outDir = args.outDir
    ? resolveOutDir(args.outDir, {
        cwd: process.cwd(),
        storageDir: process.env.LOCAL_STORAGE_DIR || undefined,
      })
    : null;

  const clients = config
    ? {
        cheap: new OpenAI({ apiKey: config.apiKey, project: config.projectId, baseURL: config.baseURL, maxRetries: 0 }),
        premium: new OpenAI({ apiKey: config.apiKey, project: config.projectId, baseURL: config.baseURL, maxRetries: 0 }),
      }
    : undefined;

  const run = await runEvaluation({
    photosDir: path.resolve(process.cwd(), args.photosDir),
    identifyOnly: args.identifyOnly,
    clients,
    config,
    models,
    maxCostUsd: args.maxCostUsd,
    log: (line) => console.log(redactSecrets(line, secrets)),
  });

  const { items, failures, mismatches, skipped } = run.summary;
  console.log(
    `\nDone (${run.mode}). ${items} item(s): ${failures} failure(s), ${mismatches} mismatch(es), ${skipped} skipped.`
  );
  for (const usage of run.usage) {
    console.log(
      `${usage.action} ${usage.model}: ${usage.calls} call(s), ${usage.failedCalls} failed, ` +
        `median ${usage.medianMs} ms, max ${usage.maxMs} ms, ${usage.inputTokens} in / ` +
        `${usage.outputTokens} out tokens (${usage.reasoningTokens} reasoning), ` +
        `est. ${usage.costUsd === null ? "unknown cost" : `$${usage.costUsd.toFixed(5)}`}`
    );
  }
  if (run.abortedReason) {
    console.log(`Aborted: ${run.abortedReason}.`);
  }

  if (outDir) {
    const file = await writeResults(outDir, run, secrets);
    console.log(`Results written to ${file}`);
  }

  if (failures > 0 || mismatches > 0 || run.abortedReason) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(redactSecrets(message, [process.env.OPENAI_API_KEY ?? ""]));
  process.exit(1);
});
