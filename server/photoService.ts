/**
 * PhotoService - capture evidence (Milestone 1)
 *
 * Photos are evidence with identities independent of inventory items:
 * - stored once, by photo id (photos/<id>.<ext>), with original bytes intact
 * - recorded with SHA-256, size, detected type, original filename, and source
 * - linked to zero, one, or many items; never deleted when an item is deleted
 *
 * Interpretation (identification, valuation) lives elsewhere and can change;
 * the photo record does not.
 */

import { createHash, randomUUID } from "crypto";
import type { BatchContext, CaptureBatch, CaptureSession, Collection, Photo, PhotoSource } from "@shared/schema";
import { joinPlace, placeKey, splitPlace, type KnownPlaces } from "@shared/places";
import { getMimeTypeFromBuffer } from "./fileValidation";
import type { IObjectStorage } from "./objectStorage";
import type { IStorage } from "./storage";

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export interface IncomingPhoto {
  buffer: Buffer;
  originalFilename?: string | null;
}

/** A photo with where it came from and what it currently supports */
export interface PhotoView extends Photo {
  itemIds: string[];
  sessionId: string | null;
  sessionTitle: string | null;
  context: BatchContext | null;
}

export interface RegistrationResult {
  registered: number;
  linked: number;
  alreadyRegistered: number;
  /** Object paths referenced by items whose files could not be read */
  missing: string[];
}

export interface SessionSummary extends CaptureSession {
  batchCount: number;
  photoCount: number;
  unassignedCount: number;
}

export class SessionNotFoundError extends Error {
  constructor() {
    super("Capture session not found");
    this.name = "SessionNotFoundError";
  }
}

export class CollectionNotFoundError extends Error {
  constructor() {
    super("Collection not found");
    this.name = "CollectionNotFoundError";
  }
}

export class InvalidPhotoError extends Error {
  constructor(filename: string | null | undefined) {
    super(`${filename || "A file"} is not a supported image (JPEG, PNG, or WebP).`);
    this.name = "InvalidPhotoError";
  }
}

export function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/** What the owner entered as context, without the records stored beside it */
export function ownerContext(batch: CaptureBatch): BatchContext {
  const { groupProposal: _proposal, collection: _collection, ...context } = batch.context;
  return context;
}

/** A batch's photos in the owner's order; timestamps alone can tie */
export function inOwnerOrder(batch: CaptureBatch, photos: Photo[]): Photo[] {
  const order = batch.context.collection?.photoIds;
  if (!order) return photos;
  return [...photos].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

function assertImages(files: IncomingPhoto[]): void {
  for (const file of files) {
    const mime = getMimeTypeFromBuffer(file.buffer);
    if (!mime || !EXTENSIONS[mime]) throw new InvalidPhotoError(file.originalFilename);
  }
}

/** Timestamps are ISO, or PostgreSQL's own format on rows it dated itself */
function time(value: string): number {
  return Date.parse(value) || Date.parse(value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")) || 0;
}

export class PhotoService {
  constructor(
    private storage: IStorage,
    private objectStorage: IObjectStorage
  ) {}

  /**
   * Store photos as evidence. Every file is validated before any is saved, so
   * an invalid file rejects the whole set instead of leaving a partial batch.
   */
  async ingest(
    files: IncomingPhoto[],
    options: { batchId: string | null; source: PhotoSource }
  ): Promise<Photo[]> {
    const checked = files.map((file) => {
      const mimeType = getMimeTypeFromBuffer(file.buffer);
      if (!mimeType || !EXTENSIONS[mimeType]) {
        throw new InvalidPhotoError(file.originalFilename);
      }
      return { ...file, mimeType };
    });

    const stored: Photo[] = [];
    for (const file of checked) {
      const id = randomUUID();
      const relativePath = `photos/${id}.${EXTENSIONS[file.mimeType]}`;
      await this.objectStorage.save(relativePath, file.buffer);
      stored.push(
        await this.storage.createPhoto({
          id,
          batchId: options.batchId,
          objectPath: `/objects/${relativePath}`,
          sha256: sha256(file.buffer),
          bytes: file.buffer.length,
          mimeType: file.mimeType,
          originalFilename: file.originalFilename?.slice(0, 255) || null,
          source: options.source,
          createdAt: new Date().toISOString(),
        })
      );
    }
    return stored;
  }

  /**
   * Register photos that items already reference (created before Milestone 1)
   * as evidence records, in place: files are read to hash them but never
   * moved or rewritten. Safe to run repeatedly.
   */
  async registerExistingItemPhotos(): Promise<RegistrationResult> {
    const result: RegistrationResult = { registered: 0, linked: 0, alreadyRegistered: 0, missing: [] };
    const now = new Date().toISOString();
    const before = await this.storage.getEvidenceSnapshot();
    const existingLinks = new Set(before.itemPhotos.map((link) => `${link.itemId}:${link.photoId}`));

    for (const item of await this.storage.getItems()) {
      const paths = item.imageUrls?.length ? item.imageUrls : [item.imageUrl];
      const photoIds: string[] = [];
      for (const objectPath of paths) {
        let photo = await this.storage.findPhotoByObjectPath(objectPath);
        if (photo) {
          result.alreadyRegistered += 1;
        } else {
          let buffer: Buffer;
          try {
            buffer = await this.objectStorage.read(objectPath);
          } catch {
            if (!result.missing.includes(objectPath)) result.missing.push(objectPath);
            continue;
          }
          photo = await this.storage.createPhoto({
            batchId: null,
            objectPath,
            sha256: sha256(buffer),
            bytes: buffer.length,
            mimeType: getMimeTypeFromBuffer(buffer) ?? "application/octet-stream",
            originalFilename: null,
            source: "legacy_registration",
            createdAt: now,
          });
          result.registered += 1;
        }
        photoIds.push(photo.id);
      }
      const newLinks = photoIds.filter((id) => !existingLinks.has(`${item.id}:${id}`));
      if (newLinks.length) {
        await this.storage.linkPhotos(item.id, newLinks, now);
        newLinks.forEach((id) => existingLinks.add(`${item.id}:${id}`));
        result.linked += newLinks.length;
      }
    }
    return result;
  }

  async createSession(input: { title?: string; notes?: string | null }): Promise<CaptureSession> {
    const now = new Date();
    const title = input.title?.trim().slice(0, 120) || `Capture ${now.toISOString().slice(0, 16).replace("T", " ")}`;
    return this.storage.createCaptureSession({ title, notes: input.notes?.trim() || null, createdAt: now.toISOString() });
  }

  /**
   * Add a batch of photos to a session. Context is optional free text; no AI
   * runs and no inventory entries are created. Photos start unassigned.
   */
  async addBatch(
    sessionId: string,
    files: IncomingPhoto[],
    context: BatchContext
  ): Promise<{ batch: CaptureBatch; photos: Photo[] }> {
    if (!(await this.storage.getCaptureSession(sessionId))) {
      throw new SessionNotFoundError();
    }
    // Validate before creating the batch, so a rejected upload leaves nothing behind
    assertImages(files);
    const cleaned = Object.fromEntries(
      Object.entries(context)
        .map(([key, value]) => [key, typeof value === "string" ? value.trim().slice(0, 200) : ""])
        .filter(([, value]) => value)
    ) as BatchContext;
    const batch = await this.storage.createCaptureBatch({ sessionId, context: cleaned, createdAt: new Date().toISOString() });
    const photos = await this.ingest(files, { batchId: batch.id, source: "batch_upload" });
    return { batch, photos };
  }

  /**
   * Save photos of one place as a collection. No AI runs and no items are
   * created. The batch becomes a collection only once every photo is stored;
   * if that is interrupted, the photos that arrived stay in Unsorted photos.
   */
  async createCollection(
    files: IncomingPhoto[],
    input: { location: string; container?: string; description?: string }
  ): Promise<Collection> {
    assertImages(files);
    const session = await this.createSession({ title: "Collection" });
    const { batch, photos } = await this.addBatch(session.id, files, { location: input.location, container: input.container });
    const savedAt = new Date().toISOString();
    await this.storage.updateBatchContext(batch.id, {
      ...batch.context,
      collection: {
        ...(input.description ? { description: input.description } : {}),
        photoIds: photos.map((photo) => photo.id),
        savedAt,
      },
    });
    return {
      id: batch.id,
      location: input.location,
      container: input.container || null,
      description: input.description || null,
      savedAt,
      photos,
      items: [],
      identification: "none",
    };
  }

  /** Saved collections, newest first */
  async listCollections(): Promise<Collection[]> {
    const [snapshot, items] = await Promise.all([this.storage.getEvidenceSnapshot(), this.storage.getItems()]);
    return snapshot.batches
      .flatMap((batch) => {
        const record = batch.context.collection;
        if (!record) return [];
        const photos = inOwnerOrder(batch, snapshot.photos.filter((photo) => photo.batchId === batch.id));
        const photoIds = new Set(photos.map((photo) => photo.id));
        const linked = new Set(snapshot.itemPhotos.filter((link) => photoIds.has(link.photoId)).map((link) => link.itemId));
        const saved = items.some((item) => item.identification?.group?.batchId === batch.id);
        return {
          id: batch.id,
          location: batch.context.location ?? "",
          container: batch.context.container ?? null,
          description: record.description ?? null,
          savedAt: record.savedAt,
          photos,
          items: items.filter((item) => linked.has(item.id)).map(({ id, name }) => ({ id, name })),
          identification: saved ? ("saved" as const) : batch.context.groupProposal ? ("proposed" as const) : ("none" as const),
        };
      })
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  /**
   * Correct a collection's place or description. Its photos, their order, and
   * any AI list are untouched. Items made from it follow it to the new place,
   * unless the owner gave them a location of their own.
   */
  async updateCollection(
    id: string,
    change: { location?: string; container?: string; description?: string }
  ): Promise<Collection> {
    const batch = await this.storage.getCaptureBatch(id);
    const record = batch?.context.collection;
    if (!batch || !record) throw new CollectionNotFoundError();
    const now = new Date().toISOString();
    const before = joinPlace(batch.context);
    const place = {
      location: change.location ?? batch.context.location,
      container: (change.container ?? batch.context.container) || undefined,
    };
    await this.storage.updateBatchContext(id, {
      ...batch.context,
      ...place,
      collection: { ...record, description: (change.description ?? record.description) || undefined, updatedAt: now },
    });

    const after = joinPlace(place);
    if (after !== before) {
      for (const item of await this.storage.getItems()) {
        const follows =
          item.identification?.group?.batchId === id &&
          item.location === before &&
          item.userAssertions?.location?.source === "batch_context";
        if (!follows) continue;
        await this.storage.updateItem(item.id, {
          location: after,
          userAssertions: { ...item.userAssertions, location: { source: "batch_context", assertedAt: now } },
        });
      }
    }
    return (await this.listCollections()).find((collection) => collection.id === id)!;
  }

  /** Places and containers already in use, most recent first, one spelling each */
  async listPlaces(): Promise<KnownPlaces> {
    const [snapshot, items] = await Promise.all([this.storage.getEvidenceSnapshot(), this.storage.getItems()]);
    const used = [
      ...snapshot.batches.map(({ context, createdAt }) => ({
        location: context.location ?? "",
        container: context.container ?? "",
        at: time(context.collection?.updatedAt ?? context.collection?.savedAt ?? createdAt),
      })),
      ...items.map((item) => ({
        ...splitPlace(item.location ?? ""),
        at: time(item.userAssertions?.location?.assertedAt ?? item.createdAt),
      })),
    ].sort((a, b) => b.at - a.at);

    const locations = new Map<string, string>();
    const containers = new Map<string, { id: string; location: string | null }>();
    for (const { location, container } of used) {
      const key = placeKey(location);
      if (key && !locations.has(key)) locations.set(key, location.trim());
      const containerKey = placeKey(container);
      if (!containerKey) continue;
      const known = containers.get(containerKey);
      if (!known) containers.set(containerKey, { id: container.trim(), location: location.trim() || null });
      else if (!known.location) known.location = location.trim() || null;
    }
    return { locations: Array.from(locations.values()), containers: Array.from(containers.values()) };
  }

  async listSessions(): Promise<SessionSummary[]> {
    const snapshot = await this.storage.getEvidenceSnapshot();
    const linked = new Set(snapshot.itemPhotos.map((link) => link.photoId));
    // Photos in a collection are already filed
    snapshot.batches.forEach((batch) => batch.context.collection?.photoIds.forEach((id) => linked.add(id)));
    return snapshot.sessions
      .map((session) => {
        const batchIds = new Set(snapshot.batches.filter((b) => b.sessionId === session.id).map((b) => b.id));
        const sessionPhotos = snapshot.photos.filter((p) => p.batchId && batchIds.has(p.batchId));
        return {
          ...session,
          batchCount: batchIds.size,
          photoCount: sessionPhotos.length,
          unassignedCount: sessionPhotos.filter((p) => !linked.has(p.id)).length,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Photos with their source batch context and linked items */
  async listPhotos(filter: { unassigned?: boolean } = {}): Promise<PhotoView[]> {
    const snapshot = await this.storage.getEvidenceSnapshot();
    const batches = new Map(snapshot.batches.map((batch) => [batch.id, batch]));
    const sessions = new Map(snapshot.sessions.map((session) => [session.id, session]));
    const views = snapshot.photos.map((photo) => {
      const batch = photo.batchId ? batches.get(photo.batchId) : undefined;
      const session = batch ? sessions.get(batch.sessionId) : undefined;
      return {
        ...photo,
        itemIds: snapshot.itemPhotos.filter((link) => link.photoId === photo.id).map((link) => link.itemId),
        sessionId: session?.id ?? null,
        sessionTitle: session?.title ?? null,
        context: batch ? ownerContext(batch) : null,
      };
    });
    if (!filter.unassigned) return views;
    // Photos in a collection are already filed
    return views.filter((view) => view.itemIds.length === 0 && !(view.batchId && batches.get(view.batchId)?.context.collection));
  }
}
