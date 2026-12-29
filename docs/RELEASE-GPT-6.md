# Proposed release: GPT-6 models

**Status: proposed, not approved. Nothing has been pushed or deployed.** Finish before 2027-01-14, when OpenAI retires GPT-4o and identification and valuation stop working in the current production version.

## What ships

Branch `feat/gpt-6-luna`, based on `main` at `fe8bf68`:

- GPT-6.1 Terra for identification and GPT-6 Luna for valuation, configurable, no automatic fallback. See [the comparison](AI-MODEL-COMPARISON.md).
- Specific, sanitized messages and logs when OpenAI fails.
- `@types/pg`, evaluation tool changes, and documentation.

No database migration and no new required settings. Prompts, response checks, and the rules that protect user-confirmed details are unchanged. AI results stay provisional: users can edit or confirm them.

## Before release (owner)

1. In the **production** OpenAI project (not MyInventory-Test), allow `gpt-6.1-terra` and `gpt-6-luna`. Keep the GPT-4o models allowed for rollback.
2. Check the credit balance and spending limit, and consider auto-recharge or a low-balance alert.
3. In Railway, confirm the active deployment is `fe8bf68` and that no `AI_*` variables are set, so the defaults apply.
4. Decide how to handle browser tests. The CI "E2E Tests" job already fails on `main` and was fixed only on `development`. Either bring over those CI fixes first, or accept that one known failure. Server, client, and Context Guard checks must pass.

## Release (each step needs approval)

1. Push `feat/gpt-6-luna` and open a pull request into `main`.
2. Review the changes and CI results.
3. Merge. **Railway deploys every push to `main`, so merging is the production release.**
4. Confirm in Railway that the new commit is active and the app started.

## Check production (about $0.02)

The app does not display model names. To see them, open the browser's Network panel and look at each response.

1. Identify one non-sensitive item. The response's `identification.model` should be `gpt-6.1-terra`.
2. Estimate its value. The response's `valuation.model` should be `gpt-6-luna`.
3. Edit or confirm a detail, identify again, and check that it is kept.
4. Look for `Identify failed:` or `Estimate value failed:` in the Railway logs. The `kind` and `status` fields give the cause.

A passing `/api/health/openai/live` is not enough: it does not test billing or model use.

## Rollback

- **Only the models are a problem:** set `AI_IDENTIFY_MODEL`, `AI_VALUATION_MODEL`, or both in Railway and restart. For example, `AI_VALUATION_MODEL=gpt-6.1-terra`.
- **The release is a problem:** redeploy `fe8bf68` in Railway. No database change is needed.
- Both GPT-4o and `fe8bf68` stop being usable for AI on 2027-01-14. After that, fix forward.

## Afterwards

Merge `main` into `development`. A trial merge shows one conflict, in `server/services.ts`. The other unreleased work on `development` includes migration 0005 and is not part of this release.
