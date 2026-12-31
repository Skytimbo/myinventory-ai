import { sql } from "drizzle-orm";
import { pgTable, text, uuid, decimal, jsonb, integer, primaryKey } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { VALUATION_ASSUMPTIONS, VALUATION_SCOPES } from "./valuationVocabulary";

export const analysisMetadataSchema = z
  .object({
    model: z.string().optional(),
    timestamp: z.string().optional(),
    version: z.string().optional(),
    imageHash: z.string().optional(),
    latencyMs: z.number().optional(),
    note: z.string().nullable().optional(),
  })
  .nullable();

export type AnalysisMetadata = z.infer<typeof analysisMetadataSchema>;

export const confidenceLevelSchema = z.enum(["low", "medium", "high"]);
export type ConfidenceLevel = z.infer<typeof confidenceLevelSchema>;

/** Where an object is in an upright photo, as fractions of its width and height */
export const photoBoxSchema = z
  .object({
    left: z.number().min(0).max(1),
    top: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .strict()
  .refine((box) => box.left + box.width <= 1.001 && box.top + box.height <= 1.001, "Box is outside the photo");
export type PhotoBox = z.infer<typeof photoBoxSchema>;

/** Which photo pictures an item, and which part of it; a null box is the whole photo */
export const photoCropSchema = z.object({ photoId: z.string().max(64), box: photoBoxSchema.nullable() }).strict();
export type PhotoCrop = z.infer<typeof photoCropSchema>;

/** Result of the Identify action (migration 0003). Never contains monetary values. */
export const identificationSchema = z
  .object({
    confidence: z.number(),
    uncertainty: confidenceLevelSchema,
    notes: z.string().nullable(),
    alternatives: z.array(z.string()),
    model: z.string(),
    identifiedAt: z.string(),
    promptVersion: z.string(),
    // AI values that were NOT applied because the user had asserted the field
    suggestions: z
      .object({
        name: z.string(),
        description: z.string(),
        category: z.string(),
        tags: z.array(z.string()),
      })
      .partial()
      .optional(),
    // Only on items created by confirming a group-inventory list
    group: z
      .object({
        batchId: z.string(),
        proposalId: z.string(),
        /** Fingerprint of the confirmed list; repeating the same save is harmless */
        confirmationId: z.string(),
        /** Supporting photos: the item's own picture first, then clearest first */
        photoIds: z.array(z.string()),
        /** The part of the first photo that shows this item; absent on older items */
        picture: photoCropSchema.optional(),
        /** What the AI proposed, before any correction */
        observed: z.object({
          name: z.string(),
          description: z.string(),
          category: z.string(),
          position: z.string().nullable(),
          components: z.array(z.string()),
          partiallyVisible: z.boolean(),
        }),
        /** What the owner stated when confirming */
        confirmed: z.object({ contents: z.array(z.string()), confirmedAt: z.string() }),
      })
      .optional(),
  })
  .nullable();

export type Identification = NonNullable<z.infer<typeof identificationSchema>>;

export {
  VALUATION_ASSUMPTIONS,
  VALUATION_SCOPES,
  type ValuationAssumption,
  type ValuationScope,
} from "./valuationVocabulary";

/**
 * Result of the Estimate Value action (migration 0003).
 * "not_evaluated" is never stored: it is the absence of a valuation.
 * Every estimate is an indicative private-party secondhand resale value.
 */
export const valuationSchema = z
  .object({
    status: z.enum(["estimated", "nonmarketable", "insufficient_information"]),
    marketability: z.enum(["marketable", "nonmarketable", "uncertain"]),
    marketabilityReason: z.string(),
    currency: z.literal("USD"),
    low: z.string().nullable(),
    likely: z.string().nullable(),
    high: z.string().nullable(),
    confidence: confidenceLevelSchema.nullable(),
    rationale: z.string(),
    missingInformation: z.array(z.string()),
    // Set by the server, never by the model. "model_judgment" means no
    // marketplace data was retrieved.
    evidence: z.object({
      basis: z.literal("model_judgment"),
      note: z.string(),
    }),
    basedOn: z.object({
      name: z.string(),
      category: z.string(),
      identifiedAt: z.string().nullable(),
    }),
    model: z.string(),
    evaluatedAt: z.string(),
    promptVersion: z.string(),
    staleAt: z.string().nullable(),
    staleReason: z.string().nullable(),
    // valuation-v4+. Absent on earlier records, which have no recorded basis
    // and must not be reinterpreted. null/[] on non-estimated outcomes.
    scope: z.enum(VALUATION_SCOPES).nullable().optional(),
    assumptions: z.array(z.enum(VALUATION_ASSUMPTIONS)).optional(),
  })
  .nullable();

export type Valuation = NonNullable<z.infer<typeof valuationSchema>>;

/** Item fields a user can assert (Milestone 1). AI identification never overwrites an asserted field. */
export const ASSERTABLE_FIELDS = ["name", "description", "category", "tags", "location", "notes"] as const;
export type AssertableField = (typeof ASSERTABLE_FIELDS)[number];

/**
 * Provenance of a user-supplied value. "user": typed or confirmed by the user;
 * "batch_context": supplied as capture-batch context. Both are user
 * assertions, not independently verified facts.
 */
export const userAssertionSchema = z.object({
  source: z.enum(["user", "batch_context"]),
  assertedAt: z.string(),
});
export type UserAssertion = z.infer<typeof userAssertionSchema>;
export type UserAssertions = Partial<Record<AssertableField, UserAssertion>>;

export const inventoryItems = pgTable("inventory_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  tags: text("tags").array().notNull().default(sql`ARRAY[]::text[]`),
  imageUrl: text("image_url").notNull(), // FOUNDATION: See FOUNDATION.md Principle 1 for imageUrl → imageUrls migration path (PRD 0004+)
  imageUrls: text("image_urls").array().$type<string[]>(), // FOUNDATION: Multi-image support (PRD 0004) - nullable for backwards compatibility
  barcodeData: text("barcode_data").notNull(),
  // LEGACY: written only by the pre-0003 combined analysis. Current code never
  // writes these; they are preserved as-is and shown as legacy estimates.
  estimatedValue: decimal("estimated_value", { precision: 10, scale: 2 }),
  valueConfidence: text("value_confidence"),
  valueRationale: text("value_rationale"),
  location: text("location"),
  analysisMetadata: jsonb("analysis_metadata").$type<AnalysisMetadata>(),
  identification: jsonb("identification").$type<Identification>(),
  valuation: jsonb("valuation").$type<Valuation>(),
  // Milestone 1 (migration 0004)
  notes: text("notes"),
  userAssertions: jsonb("user_assertions").$type<UserAssertions>(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// ---------------------------------------------------------------------------
// Capture evidence (migration 0004). Photos have identities independent of
// inventory items; an item references photos through item_photos, so one
// photo can support several items and a photo may support none.
// ---------------------------------------------------------------------------

/** Optional context a user supplies for a capture batch (all free text) */
export interface BatchContext {
  location?: string;
  category?: string;
  container?: string;
  purpose?: string;
}

/** One distinct object the AI proposes from a group of photos. Nothing here is confirmed. */
export interface GroupProposalItem {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  confidence: number;
  notes: string | null;
  alternatives: string[];
  /** Where it is in the photos, to tell similar objects apart */
  position: string | null;
  /** Photos that show it, clearest first */
  photoIds: string[];
  /** Where it is in each of photoIds, or null; absent on older proposals */
  boxes?: Array<PhotoBox | null>;
  partiallyVisible: boolean;
  /** Associated parts seen with it, e.g. a charger with a drill */
  components: string[];
  /** Ids of other proposals that may be this same physical object */
  possiblySameAs: string[];
}

export interface GroupProposal {
  items: GroupProposalItem[];
  notes: string | null;
  model: string;
  promptVersion: string;
  analyzedAt: string;
}

/** Marks a batch the owner saved as one collection: a place and what is in it */
export interface CollectionRecord {
  description?: string;
  /** Every photo, in the order the owner arranged them */
  photoIds: string[];
  savedAt: string;
  /** Last change to the location, container, or description */
  updatedAt?: string;
}

/**
 * The batch's JSON column: the owner's context, plus the AI's proposal and the
 * collection record under their own keys. Neither is ever shown as context.
 */
export type StoredBatchContext = BatchContext & { groupProposal?: GroupProposal; collection?: CollectionRecord };

export const PHOTO_SOURCES = ["batch_upload", "item_upload", "legacy_registration"] as const;
export type PhotoSource = (typeof PHOTO_SOURCES)[number];

export const captureSessions = pgTable("capture_sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  notes: text("notes"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const captureBatches = pgTable("capture_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  sessionId: uuid("session_id").notNull().references(() => captureSessions.id),
  context: jsonb("context").$type<StoredBatchContext>().notNull().default(sql`'{}'::jsonb`),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const photos = pgTable("photos", {
  id: uuid("id").defaultRandom().primaryKey(),
  batchId: uuid("batch_id").references(() => captureBatches.id),
  objectPath: text("object_path").notNull().unique(),
  sha256: text("sha256").notNull(),
  bytes: integer("bytes").notNull(),
  mimeType: text("mime_type").notNull(),
  originalFilename: text("original_filename"),
  source: text("source").$type<PhotoSource>().notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const itemPhotos = pgTable(
  "item_photos",
  {
    itemId: uuid("item_id").notNull().references(() => inventoryItems.id, { onDelete: "cascade" }),
    photoId: uuid("photo_id").notNull().references(() => photos.id),
    position: integer("position").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [primaryKey({ columns: [table.itemId, table.photoId] })]
);

export type CaptureSession = typeof captureSessions.$inferSelect;
export type CaptureBatch = typeof captureBatches.$inferSelect;
export type Photo = typeof photos.$inferSelect;
export type InsertPhoto = typeof photos.$inferInsert;

/** A saved collection as returned by /api/collections; its id is its batch id */
export interface Collection {
  id: string;
  location: string;
  container: string | null;
  description: string | null;
  savedAt: string;
  photos: Photo[];
  /** Items linked to any of its photos */
  items: Array<{ id: string; name: string }>;
  /** none: never identified; proposed: a list awaits review; saved: items were created from it */
  identification: "none" | "proposed" | "saved";
}
export type ItemPhoto = typeof itemPhotos.$inferSelect;

export const insertInventoryItemSchema = createInsertSchema(inventoryItems, {
  analysisMetadata: analysisMetadataSchema.optional(),
  identification: identificationSchema.optional(),
  valuation: valuationSchema.optional(),
  userAssertions: z.record(userAssertionSchema).nullable().optional(),
}).omit({
  id: true,
  createdAt: true,
});

/** An item whose id is chosen by the server, so a repeated insert is rejected */
export type InsertInventoryItemWithId = InsertInventoryItem & { id: string };
export type InsertInventoryItem = z.infer<typeof insertInventoryItemSchema>;
export type InventoryItem = typeof inventoryItems.$inferSelect;
