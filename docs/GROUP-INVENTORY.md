# Group inventory

Inventory several possessions from up to four photos of the same group: photograph, review, confirm. **Status: tested with mocked AI only. Not released.**

## Workflow

1. **Photograph.** The photos become an ordinary capture batch, with location and container entered once.
2. **Review.** One request to the identification model (GPT-6.1 Terra by default) returns a list of proposed objects. Correct names, confirm contents, or leave items out.
3. **Confirm.** Only now are items created, each linked to the photos that show it.

## Rules

- One object seen in several photos is one item. Similar objects are separate when one photo shows both.
- The server never merges proposals. Two with the same name that never appear in the same photo are flagged as a possible double count for the owner to decide.
- A proposal that no photo supports is left out, and the list says so.
- Accessories the AI saw stay observations until the owner taps them. Confirmed contents go in the item's notes. `identification.group` keeps what the AI saw beside what the owner confirmed.
- The proposal is stored in `capture_batches.context.groupProposal`, so reopening the page never repeats the paid call. No migration is needed.
- Item ids are derived from the batch and saved in one statement. Repeating a save returns the same items; saving a different list for the same group is refused.
- Identify and Estimate Value are refused for these items, because both assume every photo shows a single item.

## Endpoints

- `GET /api/capture-batches/:id/group`: photos, proposal, and saved items. Never runs AI.
- `POST /api/capture-batches/:id/group-proposal`: proposes items, or returns the stored proposal.
- `POST /api/capture-batches/:id/group-items`: creates the confirmed items.

## Known limits

- Up to 4 photos and 40 items per group. An object the AI missed can be added from All photos.
- Corrections made during review are lost if the page reloads; the AI's list is not.
- How well the model matches objects across real photos has not been tested.
