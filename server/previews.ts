/**
 * Small copies of photos for browsing. They are derived: made on first view,
 * kept beside the originals under previews/, left out of backups, and safe to
 * delete. Originals are only ever read.
 */
import type { IObjectStorage } from "./objectStorage";

/** Shorter side in pixels: sharp enough for a card that fills a phone screen */
const SMALL = 600;

/** Loaded on first use: if its native library can't load on a server, only previews are lost, not the app */
const loadSharp = async () => (await import("sharp")).default;

/** A write cut short, e.g. by a full disk, must not be served forever */
const isWholeWebp = (file: Buffer) => file.length > 12 && file.readUInt32LE(4) + 8 === file.length;

export class PreviewService {
  private running = new Map<string, Promise<Buffer | null>>();

  private warned = false;

  constructor(
    private objectStorage: IObjectStorage,
    private getSharp: typeof loadSharp = loadSharp
  ) {}

  /** A small WebP of a stored photo, or null if one can't be made */
  small(objectPath: string): Promise<Buffer | null> {
    const running = this.running.get(objectPath);
    if (running) return running;
    const request = this.load(objectPath).finally(() => this.running.delete(objectPath));
    this.running.set(objectPath, request);
    return request;
  }

  /** @throws ObjectNotFoundError if there is no such photo */
  private async load(objectPath: string): Promise<Buffer | null> {
    if (objectPath.startsWith("/objects/previews/")) return null;
    const cachePath = `previews/${SMALL}/${objectPath.replace(/^\/objects\//, "")}.webp`;
    const cached = await this.objectStorage.read(`/objects/${cachePath}`).catch(() => null);
    if (cached && isWholeWebp(cached)) return cached;

    const sharp = await this.getSharp().catch((error) => {
      if (!this.warned) console.error("Previews are off; serving originals:", error instanceof Error ? error.message : "unknown error");
      this.warned = true;
      return null;
    });
    if (!sharp) return null;

    const original = await this.objectStorage.read(objectPath);
    let preview: Buffer;
    try {
      preview = await sharp(original)
        .rotate() // upright, as browsers show the original; location and other metadata are dropped
        .resize({ width: SMALL, height: SMALL, fit: "outside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    } catch {
      return null;
    }
    await this.objectStorage.save(cachePath, preview).catch((error) => {
      console.warn("Preview not kept:", error instanceof Error ? error.message : "unknown error");
    });
    return preview;
  }
}
