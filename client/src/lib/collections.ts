import { looseKey, placeKey, placeParts, type KnownPlaces } from "@shared/places";
import type { Collection } from "@shared/schema";

const words = (text: string) => text.toLowerCase().split(/[\s/›>·,.;:()#_-]+/).filter(Boolean);
const isNumber = (word: string) => /^\d+$/.test(word);

/** Every word typed must start a word of the text; numbers must be equal */
export function matchesText(text: string, query: string): boolean {
  const known = words(text);
  return words(query).every((word) =>
    known.some((other) => (isNumber(word) && isNumber(other) ? Number(word) === Number(other) : other.startsWith(word)))
  );
}

/** Searches the location, description, and container ID */
export function matchesCollection(collection: Collection, query: string): boolean {
  const typed = words(query);
  const container = words(collection.container ?? "").join("");
  // "bin14" also finds BIN-14
  if (typed.length > 0 && typed.join("").length > 1 && container.includes(typed.join(""))) return true;
  return matchesText([collection.location, collection.description, collection.container].filter(Boolean).join(" "), query);
}

const within = (location: string, place: string) => {
  const [inner, outer] = [placeParts(location), placeParts(place)].map((list) => list.map((part) => part.toLowerCase()));
  return outer.every((part, index) => inner[index] === part);
};

/** Every place collections are in, including the places around them: a house, its rooms, their shelves */
export function places(collections: Collection[]): string[] {
  const found = new Map<string, string>();
  for (const { location } of collections) {
    const path = placeParts(location);
    path.forEach((_, index) => {
      const place = path.slice(0, index + 1).join(" / ");
      if (!found.has(place.toLowerCase())) found.set(place.toLowerCase(), place);
    });
  }
  return Array.from(found.values()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export const inPlace = (collection: Collection, place: string) => !place || within(collection.location, place);

export const NO_KNOWN_PLACES: KnownPlaces = { locations: [], containers: [] };

/** The spelling already saved when only capitals or spacing differ; otherwise the text as typed */
export function savedSpelling(text: string, saved: string[]): string {
  return saved.find((other) => placeKey(other) === placeKey(text)) ?? text.trim();
}

/** A saved entry this is probably meant to be, such as BIN-014 for "bin 14" */
export function nearDuplicate(text: string, saved: string[]): string | null {
  if (!placeKey(text) || saved.some((other) => placeKey(other) === placeKey(text))) return null;
  return saved.find((other) => looseKey(other) === looseKey(text)) ?? null;
}

export const findContainer = (known: KnownPlaces, id: string) =>
  placeKey(id) ? known.containers.find((container) => placeKey(container.id) === placeKey(id)) : undefined;
