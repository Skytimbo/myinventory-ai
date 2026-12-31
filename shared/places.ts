/** Locations and container IDs are free text; these keep one place from being saved under several spellings */

export interface KnownPlaces {
  /** Most recently used first */
  locations: string[];
  /** With the location each was last saved in */
  containers: Array<{ id: string; location: string | null }>;
}

/** "Lake Street / Bookcase / Shelf 1" → its parts, outermost first */
export const placeParts = (location: string): string[] =>
  location.split(/[/›>]/).map((part) => part.trim()).filter(Boolean);

/** Equal for the same words, whatever the capitals and spacing */
export const placeKey = (text: string): string =>
  placeParts(text).map((part) => part.toLowerCase().replace(/\s+/g, " ")).join("/");

/** Also equal without separators or leading zeros: BIN-014, Bin 14. Only good for asking, never for assuming. */
export const looseKey = (text: string): string =>
  placeParts(text)
    .map((part) =>
      part
        .toLowerCase()
        .replace(/(\d)[\s._#-]+(?=\d)/g, "$1|")
        .replace(/[\s._#-]+/g, "")
        .replace(/(\D|^)0+(?=\d)/g, "$1")
    )
    .join("/");

/** An item's single location text, from a place and the container in it */
export const joinPlace = (place: { location?: string | null; container?: string | null }): string =>
  [place.location, place.container].map((part) => part?.trim()).filter(Boolean).join(" › ");

/** The reverse, for item locations made by joinPlace */
export function splitPlace(text: string): { location: string; container: string } {
  const at = text.lastIndexOf(" › ");
  return at < 0 ? { location: text, container: "" } : { location: text.slice(0, at), container: text.slice(at + 3) };
}
