# Development handoff

Checkpoint: end of Milestone 1, 2026-10-24. Branch `development` at `5d65f18` before this document's commit.

## Product vision

MyInventory is an easy-to-use system for capturing, organizing, finding, and eventually managing physical possessions.

**Capture quickly. Preserve evidence. Interpret provisionally. Organize progressively. Retrieve intelligently.**

Users should encounter minimal friction, with deeper inquiry available at their discretion.

Guiding principles in force:

- Photos are evidence. They have their own identities, original bytes, and recorded hashes, independent of any inventory item. One photo may support several items, or none yet.
- AI output is provisional. User-entered and user-confirmed details are assertions that AI never silently overwrites; differing AI values become suggestions.
- Identification and valuation are independent. An unknown value is not zero; nonmarketable objects get no invented price; no comparable-sales evidence is claimed unless actually retrieved; stale and legacy estimates do not count as current.
- Capture does not force cataloguing: uploads can stay unsorted.
- Keep a simple modular monolith. No microservices, governance frameworks, or general knowledge graphs without a concrete need.
- Production changes only by explicit, reviewed release. All other work stays local on `development`.

Long-term direction (not started): multi-object photos, room captures, video, better recognition, grouping, labelled containers, location hierarchies, natural-language retrieval, decluttering help, and evidence-preserving exports usable by QuantaIQ.

## Branches and production

| Ref | Commit | Meaning |
|---|---|---|
| `origin/main` | `e6b5998` | Production since 2026-12-29. Railway deploys every push to GitHub `main`. |
| `release/group-inventory` | based on `e6b5998` | Collections and group inventory, awaiting approval. Local only. |
| `feat/group-inventory` | `c973f0a` | The interface the owner approved. Feature work is frozen. |
| `development` | `faf131d` | Other unreleased work, including migration 0005. |

The sections below describe the Milestone 1 checkpoint unless they are dated later.

## Status

**Milestone 0, safe local development: complete** (`3e1e9e9`). Local PostgreSQL `myinventory_dev`, `.env.development`, mock AI, photos in `uploads-dev/`, fail-closed guards that refuse any non-local database before connecting.

**Milestone 1, capture evidence and user assertions: complete.**

| Stage | Commit | Delivered |
|---|---|---|
| 1. Evidence foundation | `bbdf444` | Migration 0004 (additive): `capture_sessions`, `capture_batches`, `photos`, `item_photos`, item `notes` and `user_assertions`; registration of existing photos in place |
| 2. Batch capture | `46aaf30` | Multi-photo upload into sessions with optional context, Unsorted photos tray, items created from selected photos |
| 3. Editing and confirmation | `4e44a45` | Edit dialog with provenance labels, one-click confirm, AI suggestions with one-click Use, re-identify preserves assertions |
| 4. Backup and restore | `5d65f18` | Archive `0004_capture_evidence` with all evidence and every photo (including unassigned), hash and relationship checks, `pnpm restore:local` |

Also on `development` and unreleased: valuation-v4 (`c39ad38`).

## Local development

```bash
pnpm dev:setup              # create .env.development, myinventory_dev, schema, synthetic seed
pnpm dev:local              # start the app
open http://localhost:5001  # 5001: macOS AirPlay Receiver holds 5000
pnpm dev:reset              # wipe local rows and uploads-dev photos, re-seed
pnpm dev:reset --empty      # wipe without re-seeding (before a restore)
pnpm restore:local <archive.tar.gz>   # restore into the empty local database
pnpm test:server && pnpm test:client && pnpm exec tsc && pnpm build
```

Details: `docs/LOCAL-DEVELOPMENT.md` (workflow, guards, the old `.env`) and `docs/BACKUP-RESTORE.md`.

At this checkpoint `myinventory_dev` holds a restored copy of synthetic data (11 items, 20 photos, 6 unassigned). The disposable database `mi_m1_restorecheck` (migrated through 0004, empty) remains. The older `mi_*` rehearsal databases contain production copies and must not be deleted or used for development.

## Test results (at `5d65f18`)

- Server: 338/338 passed. Client: 61/61 passed. Type check and production build pass. No new lint warnings.
- Workflow test (`server/tests/backupEndpoint.spec.ts`): batch upload with context → several items → edit and confirm → re-identify keeps confirmations → original bytes served → backup → restore verification.
- Live local run with synthetic data and mock AI:
  - The in-app backup (11 items, 20 photos, 6 unassigned) passed `pnpm restore:verify` into `mi_m1_restorecheck`.
  - `pnpm restore:local` refused while the database had rows. After `dev:reset --empty` it restored the collection, and a second run refused.
  - A backup taken after the restore matched the original exactly (inventory JSON, manifest, CSV, all 20 image files).
- Browser: the restored collection, the Unsorted tray with context, and the edit dialog's provenance labels and suggestions were checked visually on desktop width only.

## Production incidents

**2026-12-28: identification and valuation unavailable. Resolved.**

- **Cause:** the OpenAI account was out of credit (`credit_balance_exhausted`). It was not a code, model, or request-format failure.
- **Fix:** the owner added $5 of credit, which restored both actions. No deploy or settings change was needed.
- **Why it was hard to see:** the app showed only a generic failure, and `GET /api/health/openai/live` still passed because it only lists models. Branch `feat/gpt-6-luna` (unreleased) shows and logs the specific cause.
- **Still to do:** the credit can run out again. Consider auto-recharge or a low-balance alert in OpenAI billing.

## Pending release: collections and group inventory

Procedure, Railway test results, backup steps, and rollback: [RELEASE-GROUP-INVENTORY.md](RELEASE-GROUP-INVENTORY.md). Push, pull request, merge, and deployment each need the owner's approval.

## Released 2026-12-29: GPT-6 models

Pull request 8, from branch `feat/gpt-6-luna`, replaced GPT-4o, which OpenAI retires on 2027-01-14, with GPT-6.1 Terra for identification and GPT-6 Luna for valuation. Results: [AI-MODEL-COMPARISON.md](AI-MODEL-COMPARISON.md). Procedure: [RELEASE-GPT-6.md](RELEASE-GPT-6.md).

## Local feature: group inventory

Branch `feat/group-inventory`, built on `feat/gpt-6-luna`. **Not pushed, not released.** Photograph several things together, review one list with a cropped picture of each item, and save. Design and rules: [GROUP-INVENTORY.md](GROUP-INVENTORY.md). No migration beyond 0004.

Live test on 2026-12-30, with the owner's Android phone, a temporary local database, and GPT-6.1 Terra:

| Run | Result | Cost |
|---|---|---|
| Group 1 | Exploratory, not scored | $0.030 |
| Group 2: six household objects, three angles | 6 of 6 found; none missing, invented, duplicated, or merged; all photo links correct. It also listed a real seventh object at the edge of one photo, which the owner removed. | $0.017 |
| Group 2 again, with crops | Exactly the six objects; 18 of 18 crops usable (six objects in three photos). Some include part of a neighboring object. | $0.018 |
| **Total** | 3 calls, the approved limit | **$0.065** of a $0.25 cap |

Phone usability feedback from the owner:

- **First version:** the way to save was not clear, and every entry showed the same group photo. The review screen was changed to include everything by default, with one Save button, a clear saved message, a way to resume a closed list, and a crop for each item.
- **After the changes:** the owner reviewed and saved the six items on the phone and is very happy with the cropped-item review.

Limits of this evidence: one easy, well-spaced group. Crowded scenes and look-alike objects have not been scored with real photos. One brand that was partly legible was not named. Calls took 36 to 58 seconds.

The photos, raw model output, and test databases stay on the owner's Mac, excluded from Git. More paid calls, a push, a release, and the features marked "not built" each need the owner's approval.

## Local feature: collections

Same branch, also not released. A space is saved as up to four photos with a location, without AI or individual items. Design and rules: [GROUP-INVENTORY.md](GROUP-INVENTORY.md). No migration beyond 0004.

- `958f8c9`: collections with search, browsing by place, a swipeable gallery, and later identification. The owner tested it on an Android phone on 2026-12-30 and passed it for usability.
- The commit after it, from the owner's feedback: one **Add** button with two choices, suggested locations and container IDs, editing a collection, and small previews for browsing. Checked with automated tests and fake AI. The owner completed the final phone check and approved the interface on 2026-12-30.

For a release:

- New dependency `sharp`, which makes previews. It installs a prebuilt binary for the server's platform. Tested with Railway's builder in a local Linux VM, not on Railway itself. If it can't load, originals are served.
- Previews add files under `previews/` in the uploads volume, roughly 50 to 200 KB per photo viewed.
- `react-webcam` was removed. **Add** now uses the phone's own camera at full resolution instead of a video frame. On a computer, **Take photo** opens a file picker.
- The header's Quick switch and Upload Image button were replaced by the item choice in **Add**, which takes up to four views instead of ten. Existing items with more photos are unaffected.

## Outstanding verification

1. **Real-browser usability.** Not yet done by a person: batch capture with real phone photos (HEIC/large JPEGs, 25+ files), the Unsorted tray, edit, confirm, and Use on a phone-width screen and on desktop. Check that labels and the confirm button read clearly and that nothing feels like a verification chore.
2. **Live 0003 backup compatibility.** Covered by unit tests only. Not yet run: restoring an actual `0003_identify_valuation` archive with `pnpm restore:local`, including the photo registration step that follows. Use an archive made from synthetic data by the `d6a6207` backup script, never a production archive.
3. Playwright end-to-end tests have not been run against Milestone 1.
4. Known gap: files in the uploads folder that no database row refers to are not backed up (2 leftover test files in `uploads-dev`).

## Next recommended task

Run outstanding verification items 1 and 2 as one bounded session before any new feature work.

1. Run `pnpm dev:reset`, then use the app in a real browser, desktop and phone width (`pnpm dev:mobile` for a phone on the same network), with your own non-sensitive test photos. Record usability problems.
2. Make a `0003_identify_valuation` archive from synthetic data: check out `d6a6207` in a separate worktree, then run its `pnpm backup` against a local 0003 database. Restore it with `pnpm dev:reset --empty` and `pnpm restore:local`, and confirm that items, images, and registered photos appear.
3. Fix whatever these turn up, then decide between preparing a production release and starting Milestone 2.

## Production release dependencies (not performed)

A release of `development` to production requires, in order, and only with explicit approval:

1. A pre-migration production backup with the backup script as of `d6a6207` (current `pnpm backup` requires 0004), verified with `pnpm restore:verify` into a local database.
2. Migration `migrations/0004_capture_evidence.sql` applied through the Neon SQL Editor. It is additive (new columns and tables only), and `d6a6207` ignores the new objects, so it can run before the deploy.
3. Merge `development` into `main` and push, which deploys to Railway. This also releases valuation-v4 (`c39ad38`).
4. Once after deploy: signed in, `POST /api/photos/register-existing` to give existing item photos evidence identities (idempotent, files untouched).
5. A post-release backup with the current `pnpm backup` or Download Backup, verified with `pnpm restore:verify` against a local database migrated through 0004.
6. Rollback: redeploy `d6a6207`. Migration 0004 can stay in place, since the old code does not read the new tables or columns. Data entered after the release in notes, assertions, and capture tables would be ignored, not lost.
