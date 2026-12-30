export const MAX_VIEWS = 4;
/** The server's limit per photo */
export const MAX_PHOTO_MB = 10;
/** Listing JPEG makes iPhones convert HEIC photos */
export const PHOTO_TYPES = "image/jpeg,image/png,image/webp";

/** Which chosen photos can be added, and why the others can't. Nothing is ever shrunk or converted to fit. */
export function sortPhotos(chosen: File[], room: number): { usable: File[]; problems: string[] } {
  const problems: string[] = [];
  const usable = chosen.filter((file) => {
    if (file.type && !PHOTO_TYPES.split(",").includes(file.type)) {
      problems.push(`${file.name} was not added. Use JPEG, PNG or WebP photos. If your camera saves HEIC, choose JPEG in its settings.`);
      return false;
    }
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) {
      const size = (Math.ceil((file.size / 1024 / 1024) * 10) / 10).toFixed(1);
      problems.push(`${file.name} was not added. It is ${size} MB, and the limit is ${MAX_PHOTO_MB} MB. A lower camera resolution makes smaller photos.`);
      return false;
    }
    return true;
  });
  if (usable.length > room) {
    const extra = usable.length - room;
    problems.push(`${extra} photo${extra === 1 ? " was" : "s were"} not added, because ${MAX_VIEWS} is the most.`);
  }
  return { usable: usable.slice(0, Math.max(0, room)), problems };
}
