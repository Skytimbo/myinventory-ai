/**
 * GroupInventoryService - several possessions from one group of photos
 *
 * photograph (an ordinary capture batch) → propose (AI, once per batch) →
 * confirm (owner) → items. Photos stay independent evidence: each item links
 * to the photos that show it, and one photo may support several items.
 *
 * No item exists until the owner confirms. The proposal is stored with the
 * batch, so reopening the page neither loses it nor pays for it again.
 */

import { createHash, randomUUID } from "crypto";
import type {
  BatchContext,
  CaptureBatch,
  GroupProposal,
  GroupProposalItem,
  InsertInventoryItemWithId,
  InventoryItem,
  Photo,
  PhotoCrop,
  UserAssertions,
} from "@shared/schema";
import { confidenceToUncertainty, MAX_AI_IMAGES, type IAnalyzer } from "./analyzer";
import type { IObjectStorage } from "./objectStorage";
import { inOwnerOrder, ownerContext } from "./photoService";
import type { IStorage } from "./storage";

export type GroupErrorCode =
  | "NOT_FOUND"
  | "PHOTO_COUNT"
  | "NOT_ANALYZED"
  | "UNKNOWN_PROPOSAL"
  | "ALREADY_CONFIRMED";

export class GroupInventoryError extends Error {
  constructor(
    readonly code: GroupErrorCode,
    message: string
  ) {
    super(message);
    this.name = "GroupInventoryError";
  }
}

export interface GroupView {
  batchId: string;
  context: BatchContext;
  photos: Photo[];
  proposal: GroupProposal | null;
  /** Items already created from this group, if it was confirmed */
  savedItems: InventoryItem[];
}

/** A proposal the owner keeps, with any corrections */
export interface ConfirmedProposal {
  proposalId: string;
  name: string;
  description: string;
  category: string;
  /** Parts the owner states belong with the item */
  contents: string[];
  /** The owner's choice of picture; the clearest whole photo if absent */
  picture?: PhotoCrop;
}

export class GroupInventoryService {
  /** Joins repeated taps to the request already running, so only one is paid for */
  private running = new Map<string, Promise<GroupView>>();

  constructor(
    private storage: IStorage,
    private objectStorage: IObjectStorage,
    private analyzer: IAnalyzer
  ) {}

  async getGroup(batchId: string): Promise<GroupView> {
    const batch = await this.requireBatch(batchId);
    return {
      batchId,
      context: ownerContext(batch),
      photos: inOwnerOrder(batch, await this.storage.getBatchPhotos(batchId)),
      proposal: batch.context.groupProposal ?? null,
      savedItems: await this.findSavedItems(batchId),
    };
  }

  /** Ask the AI for the distinct objects, or return the answer already stored */
  async propose(batchId: string): Promise<GroupView> {
    const running = this.running.get(batchId);
    if (running) return running;
    const request = this.analyze(batchId).finally(() => this.running.delete(batchId));
    this.running.set(batchId, request);
    return request;
  }

  private async analyze(batchId: string): Promise<GroupView> {
    const group = await this.getGroup(batchId);
    if (group.proposal) return group;
    if (group.photos.length < 1 || group.photos.length > MAX_AI_IMAGES) {
      throw new GroupInventoryError("PHOTO_COUNT", `Use 1 to ${MAX_AI_IMAGES} photos of the same group.`);
    }

    const images: Buffer[] = [];
    for (const photo of group.photos) {
      images.push(await this.objectStorage.read(photo.objectPath));
    }
    const result = await this.analyzer.identifyGroup(images);
    const proposal: GroupProposal = {
      items: result.items.map(({ photoIndexes, ...item }) => ({
        ...item,
        photoIds: photoIndexes.map((index) => group.photos[index].id),
      })),
      notes: result.notes,
      model: result.model,
      promptVersion: result.promptVersion,
      analyzedAt: new Date().toISOString(),
    };
    // Added to what is stored, which may include a collection record
    const { context } = await this.requireBatch(batchId);
    await this.storage.updateBatchContext(batchId, { ...context, groupProposal: proposal });
    return { ...group, proposal };
  }

  /**
   * Create the items the owner confirmed. Safe to repeat: ids are derived from
   * the batch and all rows go in with one statement, so however many requests
   * arrive, a group is saved once.
   */
  async confirm(
    batchId: string,
    confirmed: ConfirmedProposal[]
  ): Promise<{ items: InventoryItem[]; alreadySaved: boolean }> {
    const batch = await this.requireBatch(batchId);
    const proposal = batch.context.groupProposal;
    if (!proposal) {
      throw new GroupInventoryError("NOT_ANALYZED", "Find the items in these photos first.");
    }
    const proposals = new Map(proposal.items.map((item) => [item.id, item]));
    const chosen = confirmed.map((entry) => ({ entry, observed: proposals.get(entry.proposalId) }));
    if (
      new Set(confirmed.map((entry) => entry.proposalId)).size !== confirmed.length ||
      chosen.some(({ entry, observed }) => !observed || (entry.picture && !observed.photoIds.includes(entry.picture.photoId)))
    ) {
      throw new GroupInventoryError("UNKNOWN_PROPOSAL", "The list does not match these photos. Reload and review it again.");
    }

    const confirmationId = createHash("sha256").update(JSON.stringify(confirmed)).digest("hex");
    let saved = await this.findSavedItems(batchId);
    let alreadySaved = saved.length > 0;
    const photos = new Map((await this.storage.getBatchPhotos(batchId)).map((photo) => [photo.id, photo]));

    if (!alreadySaved) {
      const now = new Date().toISOString();
      const rows = chosen.map(({ entry, observed }, index) =>
        toItem({ batch, proposal, photos, entry, observed: observed!, index, confirmationId, now })
      );
      try {
        saved = await this.storage.createItemsWithIds(rows);
      } catch (error) {
        // Another request may have saved this group first; anything else is a real failure
        saved = await this.findSavedItems(batchId);
        if (saved.length === 0) throw error;
        alreadySaved = true;
      }
    }

    // Repeated on every call, so a save interrupted before linking is completed
    for (const item of saved) {
      const group = item.identification!.group!;
      await this.storage.linkPhotos(item.id, group.photoIds, group.confirmed.confirmedAt);
    }

    if (saved.some((item) => item.identification!.group!.confirmationId !== confirmationId)) {
      throw new GroupInventoryError(
        "ALREADY_CONFIRMED",
        `This group was already saved as ${saved.length} item${saved.length === 1 ? "" : "s"}. Edit them in your inventory.`
      );
    }
    return { items: saved, alreadySaved };
  }

  private async requireBatch(batchId: string): Promise<CaptureBatch> {
    const batch = await this.storage.getCaptureBatch(batchId);
    if (!batch) throw new GroupInventoryError("NOT_FOUND", "Photo group not found");
    return batch;
  }

  private async findSavedItems(batchId: string): Promise<InventoryItem[]> {
    return (await this.storage.getItems()).filter((item) => item.identification?.group?.batchId === batchId);
  }
}

/** The nth item of a batch always gets the same id, so a second save collides */
function groupItemId(batchId: string, index: number): string {
  const hex = createHash("sha256").update(`group-item:${batchId}:${index}`).digest("hex");
  // Version 8 (custom) UUID layout
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function toItem(input: {
  batch: CaptureBatch;
  proposal: GroupProposal;
  photos: Map<string, Photo>;
  entry: ConfirmedProposal;
  observed: GroupProposalItem;
  index: number;
  confirmationId: string;
  now: string;
}): InsertInventoryItemWithId {
  const { batch, proposal, photos, entry, observed, index, confirmationId, now } = input;
  // The item's picture leads, so every view that uses its first photo shows the right one
  const photoIds = entry.picture
    ? [entry.picture.photoId, ...observed.photoIds.filter((id) => id !== entry.picture!.photoId)]
    : observed.photoIds;
  const supporting = photoIds.map((id) => photos.get(id)).filter((photo): photo is Photo => Boolean(photo));
  const location = [batch.context.location, batch.context.container].filter(Boolean).join(" › ");
  const byOwner = { source: "user" as const, assertedAt: now };

  // Only what the owner saw as a decision is recorded as theirs: the confirmed
  // name, anything they changed, and the contents they stated.
  const assertions: UserAssertions = { name: byOwner };
  if (entry.description !== observed.description) assertions.description = byOwner;
  if (entry.category !== observed.category) assertions.category = byOwner;
  if (location) assertions.location = { source: "batch_context", assertedAt: now };
  if (entry.contents.length) assertions.notes = byOwner;

  return {
    id: groupItemId(batch.id, index),
    name: entry.name,
    description: entry.description,
    category: entry.category,
    // Tags describe what the AI thought it was; they don't survive a correction
    tags: entry.name === observed.name ? observed.tags : [],
    imageUrl: supporting[0].objectPath,
    imageUrls: supporting.map((photo) => photo.objectPath),
    barcodeData: `INV-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`,
    location: location || null,
    notes: entry.contents.length ? `Contents: ${entry.contents.join(", ")}` : null,
    userAssertions: assertions,
    analysisMetadata: {
      model: proposal.model,
      timestamp: proposal.analyzedAt,
      version: "v3",
      imageHash: supporting[0].sha256,
      note: "Created from a confirmed group list",
    },
    identification: {
      confidence: observed.confidence,
      uncertainty: confidenceToUncertainty(observed.confidence),
      notes: observed.notes,
      alternatives: observed.alternatives,
      model: proposal.model,
      identifiedAt: proposal.analyzedAt,
      promptVersion: proposal.promptVersion,
      group: {
        batchId: batch.id,
        proposalId: observed.id,
        confirmationId,
        photoIds,
        ...(entry.picture ? { picture: entry.picture } : {}),
        observed: {
          name: observed.name,
          description: observed.description,
          category: observed.category,
          position: observed.position,
          components: observed.components,
          partiallyVisible: observed.partiallyVisible,
        },
        confirmed: { contents: entry.contents, confirmedAt: now },
      },
    },
    valuation: null,
  };
}
