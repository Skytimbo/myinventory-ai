import type { GroupProposalItem } from "@shared/schema";

/** Below this the identification is shown as uncertain, as for single items */
const CONFIDENT = 0.75;

/** Plain-language reasons the owner should look twice at a proposal */
export function proposalConcerns(item: GroupProposalItem, all: GroupProposalItem[]): string[] {
  const concerns: string[] = [];
  const twins = item.possiblySameAs
    .map((id) => all.findIndex((other) => other.id === id) + 1)
    .filter((number) => number > 0);
  if (twins.length) {
    concerns.push(`May be the same object as item ${twins.join(" and ")}. If so, leave one out.`);
  }
  if (item.partiallyVisible) concerns.push("Only partly visible.");
  if (item.confidence < CONFIDENT) concerns.push("AI is unsure what this is.");
  if (item.notes) concerns.push(item.notes);
  if (item.alternatives.length) concerns.push(`Could also be: ${item.alternatives.join(", ")}.`);
  return concerns;
}
