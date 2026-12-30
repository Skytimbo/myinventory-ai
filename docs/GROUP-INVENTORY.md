# Group inventory and collections

**Photograph a space** takes up to four photos of one place or group, then offers two choices. **Status: local testing only. Not released.**

- **Save a collection** (default): the photos and a location, as one record. No AI and no items.
- **Identify individual items**: photograph, review, save, as described below.

## Collections

- A collection has one location (required), an optional description and container ID, and 1 to 4 original photos in the owner's order.
- It is a capture batch with a `collection` record in `capture_batches.context`, so it needs no migration and is in every backup. `collection.photoIds` holds the order, because timestamps can tie.
- The batch becomes a collection only after every photo is stored. If saving is interrupted, the photos that arrived stay in Unsorted photos.
- Collections can be searched by location, description, and container ID, or browsed by any part of a location. `Lake Street / Living room / Shelf 1` is free text; ` / ` separates its parts.
- Its photos count as filed, so they are not in Unsorted photos.
- Items can be identified later from the same photos, using the workflow below. The collection stays, and lists them.
- Not built yet: editing or deleting a collection, or adding photos to one.

## Identifying items

1. **Photograph.** The photos become an ordinary capture batch, with location and container entered once.
2. **Review.** One request to the identification model (GPT-6.1 Terra by default) returns a list of proposed objects, each with its own cropped picture. Everything is included to begin with. Correct names, fix pictures, or remove items.
3. **Save.** Only now are items created, each linked to the photos that show it. Closing the list early keeps it; the home page then offers **Resume unfinished group**. A list started from a collection is resumed from that collection.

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
