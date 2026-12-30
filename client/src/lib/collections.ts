import type { Collection } from "@shared/schema";

const words = (text: string) => text.toLowerCase().split(/[\s/›>·,.;:()#_-]+/).filter(Boolean);
const isNumber = (word: string) => /^\d+$/.test(word);

/** Every word typed must start a word of the location, description, or container ID; numbers must be equal */
export function matchesCollection(collection: Collection, query: string): boolean {
  const typed = words(query);
  const container = words(collection.container ?? "").join("");
  // "bin14" also finds BIN-14
  if (typed.length > 0 && typed.join("").length > 1 && container.includes(typed.join(""))) return true;
  const known = words([collection.location, collection.description, collection.container].filter(Boolean).join(" "));
  return typed.every((word) =>
    known.some((other) => (isNumber(word) && isNumber(other) ? Number(word) === Number(other) : other.startsWith(word)))
  );
}

/** "Lake Street / Bookcase / Shelf 1" → its parts */
const parts = (location: string) => location.split(/[/›>]/).map((part) => part.trim()).filter(Boolean);
const within = (location: string, place: string) => {
  const [inner, outer] = [parts(location), parts(place)].map((list) => list.map((part) => part.toLowerCase()));
  return outer.every((part, index) => inner[index] === part);
};

/** Every place collections are in, including the places around them: a house, its rooms, their shelves */
export function places(collections: Collection[]): string[] {
  const found = new Map<string, string>();
  for (const { location } of collections) {
    const path = parts(location);
    path.forEach((_, index) => {
      const place = path.slice(0, index + 1).join(" / ");
      if (!found.has(place.toLowerCase())) found.set(place.toLowerCase(), place);
    });
  }
  return Array.from(found.values()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export const inPlace = (collection: Collection, place: string) => !place || within(collection.location, place);

/** The last few different locations used, newest first */
export function recentLocations(collections: Collection[], limit = 3): string[] {
  return Array.from(new Set(collections.map((collection) => collection.location).filter(Boolean))).slice(0, limit);
}
