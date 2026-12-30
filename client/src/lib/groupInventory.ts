import type { GroupProposalItem, PhotoCrop } from "@shared/schema";

/** Unfinished groups, oldest first, so closing the list or the page loses nothing */
const RESUME_KEY = "groupInventoryBatch";
const unfinishedGroups = () => (localStorage.getItem(RESUME_KEY) ?? "").split(",").filter(Boolean);
const draftsKey = (batchId: string) => `groupDrafts:${batchId}`;

/** The most recent unfinished group */
export const unfinishedGroup = () => unfinishedGroups().at(-1) ?? null;

export function rememberGroup(batchId: string): void {
  localStorage.setItem(RESUME_KEY, [...unfinishedGroups().filter((id) => id !== batchId), batchId].join(","));
}

/** Once saved or abandoned; also drops corrections in progress */
export function forgetGroup(batchId: string): void {
  const rest = unfinishedGroups().filter((id) => id !== batchId);
  if (rest.length) localStorage.setItem(RESUME_KEY, rest.join(","));
  else localStorage.removeItem(RESUME_KEY);
  localStorage.removeItem(draftsKey(batchId));
}

/** The owner's corrections in progress survive closing the list */
export function storeDrafts(batchId: string, drafts: Record<string, unknown>): void {
  localStorage.setItem(draftsKey(batchId), JSON.stringify(drafts));
}

export function storedDrafts(batchId: string): Record<string, object> {
  try {
    return JSON.parse(localStorage.getItem(draftsKey(batchId)) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** The AI's crop of an item in one photo, or that whole photo */
export function proposedPicture(item: GroupProposalItem, photoId: string): PhotoCrop {
  return { photoId, box: item.boxes?.[item.photoIds.indexOf(photoId)] ?? null };
}

/** Start with the clearest photo the AI could place the item in */
export function defaultPicture(item: GroupProposalItem): PhotoCrop {
  const located = item.photoIds.find((_, index) => item.boxes?.[index]);
  return proposedPicture(item, located ?? item.photoIds[0]);
}

/** Below this the identification is shown as uncertain, as for single items */
const CONFIDENT = 0.75;

/** Plain-language reasons the owner should look twice at a proposal */
export function proposalConcerns(item: GroupProposalItem, all: GroupProposalItem[]): string[] {
  const concerns: string[] = [];
  const twins = item.possiblySameAs
    .map((id) => all.findIndex((other) => other.id === id) + 1)
    .filter((number) => number > 0);
  if (twins.length) {
    concerns.push(`May be the same object as item ${twins.join(" and ")}. If so, remove one.`);
  }
  if (item.partiallyVisible) concerns.push("Only partly visible.");
  if (item.confidence < CONFIDENT) concerns.push("AI is unsure what this is.");
  if (item.notes) concerns.push(item.notes);
  if (item.alternatives.length) concerns.push(`Could also be: ${item.alternatives.join(", ")}.`);
  return concerns;
}
