# Proposed release: collections and group inventory

**Status: ready for review. Not approved for push, merge, or deployment.**

## What ships

Branch `release/group-inventory`, based on production `main` at `e6b5998`:

| Commit | Change |
|---|---|
| `835a202` | Several items from one group of photos, reviewed before saving |
| `01345be` | A cropped picture of each item |
| `958f8c9` | Save a space as a collection of photos |
| `c973f0a` | One Add button, place suggestions, collection editing, previews |
| `fac1ba0` | The app keeps running if the preview library can't load |

Design and rules: [GROUP-INVENTORY.md](GROUP-INVENTORY.md). The owner tested on an Android phone and approved the interface at `c973f0a` on 2026-12-30. The last code commit does not change the interface.

- **No migration.** The database needs 0004, which production already uses. New records go in existing JSON columns.
- **No new settings.** Identifying a group uses the same model as single items (GPT-6.1 Terra by default).
- **One new dependency:** `sharp` 0.35.6, for previews. `react-webcam` was removed.

## Railway compatibility

Tested on 2026-12-30 by building the code at `fac1ba0` with Railway's open-source builder, Railpack 0.46.2, for `linux/amd64`, and running the resulting image in production mode in a local Linux VM. This was not run on Railway itself.

| Check | Result |
|---|---|
| Environment | Debian 13, glibc 2.41, Node 20.20.2, pnpm 10.20.0. `sharp` needs Node 20.9 or later. |
| Install and build | Pass with the frozen lockfile. The prebuilt `linux-x64` binary is used; nothing is compiled. |
| Existing photos | 50 photos without previews, 49 of them readable 4000×2250 JPEGs, requested at once: 49 previews in 3.2 seconds |
| Unreadable photo | The original is served |
| Memory | 138 MB at start, 420 MB peak during that burst. Browsers load cards as they come into view, so normal use needs less. |
| Redeploy | A new container on the same volume kept every photo and preview |
| Preview storage full | The preview is still shown, but not kept |
| `sharp` can't load | The app runs, serves originals, and logs `Previews are off` |
| Originals | 50 of 50 byte-identical after every test |
| Backup | Made in the container; passed `restore:verify` on the Mac. It contains no previews. |

Confirm in the Railway dashboard, because the repository doesn't record it:

- The last build log says **Railpack**. If it says Nixpacks, that builder was not tested. A `sharp` load failure there would cost only the previews.
- The volume is mounted at `/app/uploads` and `LOCAL_STORAGE_DIR=/app/uploads`.
- The volume has free space. A preview adds about 50 to 200 KB per photo viewed. Uploads need space too, and a full volume makes uploads fail.

## Tested locally, 2026-12-30

Fake AI only. Server 402, client 94, and Playwright 18 tests pass, as do the type check and production build. A PostgreSQL backup and restore returned identical collections, photo order, items, and crops.

The branch history was scanned commit by commit: no secrets, private data, photos, raw AI output, or binary files. It does not change migrations, scripts, or CI.

Not tested: crowded scenes with real AI, and a real Railway deployment.

## Before release: back up production (owner)

Do this just before merging, so nothing is added in between.

1. Sign in to the production app. Note the item count, then click **Download Backup**.
2. On the Mac, in this repository, create an empty local database:

   ```bash
   createdb mi_release_verify
   psql -d mi_release_verify -f migrations/railway-init.sql
   psql -d mi_release_verify -f migrations/0004_capture_evidence.sql
   ```

3. Verify the archive, using the name of the file you just downloaded. [BACKUP-RESTORE.md](BACKUP-RESTORE.md#restore-verification) shows the address format; the host is `localhost` and no password is needed:

   ```bash
   DATABASE_URL_TEST='<address of mi_release_verify on this Mac>' \
   RESTORE_UPLOADS_DIR="$HOME/myinventory-release-verify" \
   pnpm restore:verify ~/Downloads/myinventory-backup-<timestamp>.tar.gz
   ```

4. Continue only if it prints `PASS` and the item count matches step 1. The folder must not exist beforehand. It will hold copies of your photos.
5. Copy the archive to a second place, such as an external drive. If your plans offer them, also take a Railway volume backup and a Neon snapshot or branch.

## Release (each step needs approval)

1. Push `release/group-inventory` and open a pull request into `main`. This does not deploy.
2. Review it and wait for every CI job to pass.
3. Make and verify the backup above.
4. Merge. **Railway deploys every push to `main`, so merging is the production release.** Use a merge commit, so the commits above stay identifiable.
5. In Railway, confirm the new commit is active and the log shows `Database connection verified` and `serving on port`.

## Check production

Steps 1 to 4 are free.

1. The item count is unchanged, and existing photos appear in the list and open at full size.
2. The log has no `Previews are off` or `Preview not kept`.
3. **Add** a collection of a non-sensitive shelf. Swipe its photos, then change its location with **Edit details**.
4. Click **Download Backup** and verify it as above, with a new empty folder.
5. Optional, about $0.02: use **Identify items** on that collection, review, and save.

## Rollback

Redeploy `e6b5998` in Railway. No database or file change is needed. Rehearsed by running `e6b5998` on a database containing collections and group items: it read everything without changing a row, served photos, and made a backup that verified.

While the older version runs:

- Collections are not shown. Their photos appear under **Unsorted photos** and return as collections after a later upgrade.
- Items from a group remain, but show the whole photo instead of the crop.
- **Don't use Identify or Re-identify on items that came from a group photo.** The older version would replace their crop and group details, and could name a neighboring object.

Restore from the backup only if data is damaged. That is a separate, manual procedure: [BACKUP-RESTORE.md](BACKUP-RESTORE.md).

## Afterwards

Merge `main` into `development`, which has one unreleased commit (`faf131d`) and its own migration 0005. Neither is part of this release.
