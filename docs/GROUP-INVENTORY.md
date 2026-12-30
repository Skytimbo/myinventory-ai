# Group inventory and collections

**Status: awaiting release. See [RELEASE-GROUP-INVENTORY.md](RELEASE-GROUP-INVENTORY.md).** One **Add** button asks what is being photographed, then takes up to four views of it:

- **A space or collection** (default): saved together with a location as one record. No AI, no items, and no values, unless the owner taps **Save and identify objects**, which saves the collection first and then starts the review described below.
- **An individual item**: one inventory entry through the existing `POST /api/items` workflow, with single-item identification and valuation. AI runs on saving unless the owner unticks it; the choice is remembered.

A link in the same dialog leads to the older upload of many photos to sort later.

## Collections

- A collection has one location (required), an optional description and container ID, and 1 to 4 original photos in the owner's order.
- It is a capture batch with a `collection` record in `capture_batches.context`, so it needs no migration and is in every backup. `collection.photoIds` holds the order, because timestamps can tie.
- The batch becomes a collection only after every photo is stored. If saving is interrupted, the photos that arrived stay in Unsorted photos.
- Collections can be searched by location, description, and container ID, or browsed by any part of a location. `Lake Street / Living room / Shelf 1` is free text; ` / ` separates its parts.
- Its photos count as filed, so they are not in Unsorted photos.
- Items can be identified later from the same photos, using the workflow below. The collection stays, and lists them.
- **Edit details** corrects the location, container ID, or description. Photos, their order, and any AI list are untouched. Items made from the collection follow it to the new place, unless the owner gave them a location of their own.
- Not built yet: deleting a collection, or adding photos to one.

## Locations and container IDs

- Both are free text with suggestions from everything saved before, latest first (`GET /api/places`). There is no separate table of places.
- Text that differs from a saved entry only in capitals or spacing is saved with the existing spelling. A nearer guess, such as `bin 14` for `BIN-014`, is only offered, never assumed.
- Choosing a known container fills in its last location if the location is empty or was filled in the same way. Otherwise the last location is offered.

## Photos and previews

- Up to 10 MB per photo; JPEG, PNG, or WebP. A photo that can't be added is named with the reason. Nothing is shrunk or converted to fit.
- Originals are stored and served byte for byte. `?size=small` on an `/objects/` path returns a WebP copy, 600 pixels on its shorter side, for lists and cards (`server/previews.ts`).
- Small copies are made on first view, without location data, and kept under `previews/` in the uploads folder. They are not in backups and can be deleted at any time. If a photo can't be shrunk, or the image library can't load on a server, the original is served.
- The collection gallery, full-size links, item crops, and AI requests use originals.

## Identifying items

1. **Photograph.** The photos are saved as a collection.
2. **Review.** One request to the identification model (GPT-6.1 Terra by default) returns a list of proposed objects, each with its own cropped picture. Everything is included to begin with. Correct names, fix pictures, or remove items.
3. **Save.** Only now are items created, each linked to the photos that show it. Closing the list early keeps it; its collection then shows **Items to review**.

## Rules

- One object seen in several photos is one item. Similar objects are separate when one photo shows both.
- The server never merges proposals. Two with the same name that never appear in the same photo are flagged as a possible double count for the owner to decide.
- A proposal that no photo supports is left out, and the list says so.
- Accessories the AI saw stay observations until the owner taps them. Confirmed contents go in the item's notes. `identification.group` keeps what the AI saw beside what the owner confirmed.
- The proposal is stored in `capture_batches.context.groupProposal`, so reopening the page never repeats the paid call. No migration is needed.
- A crop is a stored box, never a new file. The original photo is not changed. The owner can choose another angle, move or resize the box, or use the whole photo.
- An item the AI could not place in a photo gets the whole photo.
- Boxes are fractions of the upright photo, which is what both the AI and browsers see for photos with a rotation tag.
- Item ids are derived from the batch and saved in one statement. Repeating a save returns the same items; saving a different list for the same group is refused.
- Identify and Estimate Value are refused for these items, because both assume every photo shows a single item.

## Endpoints

- `GET /api/collections`: saved collections with photos and linked items, newest first.
- `POST /api/collections`: saves 1 to 4 photos with `location`, and optional `description` and `container`. Never runs AI.
- `PATCH /api/collections/:id`: corrects `location`, `container`, or `description`.
- `GET /api/places`: locations and container IDs in use, for suggestions.
- `GET /api/capture-batches/:id/group`: photos, proposal, and saved items. Never runs AI.
- `POST /api/capture-batches/:id/group-proposal`: proposes items, or returns the stored proposal.
- `POST /api/capture-batches/:id/group-items`: creates the confirmed items.

## Known limits

- Up to 4 photos and 40 items per group. An object the AI missed can be added from All photos.
- Corrections made during review are kept in that browser only until the list is saved.
- Tested with real photos on one easy, well-spaced group of six objects ([results](DEVELOPMENT-HANDOFF.md#local-feature-group-inventory)). Crowded scenes and look-alike objects have not been scored.

## Design notes: container labels (not built)

- **Later:** a printable container label with a human-readable container ID and a QR code.
- **Scanning a label (later):** opens that container and shows its group photo and what is in it. From there, look for or ask about individual items. Going the other way, finding an item shows its container and highlights it in the group photo.

## Design notes: video (not built)

Video would add choosing sharp frames and matching the same object across them. Cropping and review would then work as they do for photos.
