import { promises as fs } from "fs";
import os from "os";
import path from "path";
import express, { type NextFunction, type Request, type Response } from "express";
import OpenAI from "openai";
import request from "supertest";
import sharp from "sharp";
import { PreviewService } from "../previews";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyBackupArchive } from "../../scripts/restore-verify-archive";
import { DEFAULT_MODEL_CONFIG } from "../aiModels";
import { GROUP_PROMPT_VERSION, OpenAIAnalyzer, parseGroupIdentification } from "../analyzer";
import { ApiError } from "../errors";
import { GroupInventoryService, type ConfirmedProposal } from "../groupInventoryService";
import { registerRoutes } from "../routes";
import { createTestServices, FakeObjectStorageService, type FakeDatabaseStorage } from "../services";
import { DatabaseStorage } from "../storage";
import { PhotoService } from "../photoService";
import type { Collection, GroupProposal, InventoryItem } from "@shared/schema";
import * as answers from "./fixtures/groupAnswers";

const jpeg = (marker: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, marker]), Buffer.alloc(80, marker)]);

/** The real analyzer and SDK over a stubbed fetch; nothing is sent */
function fakeAI(answer: () => object | Response) {
  const sent: Array<{ model: string; max_completion_tokens: number; messages: Array<{ content: Array<{ type: string; text?: string }> }> }> = [];
  const client = new OpenAI({
    apiKey: "test-key",
    baseURL: "https://openai.invalid/v1",
    maxRetries: 0,
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      const reply = answer();
      return reply instanceof Response
        ? reply
        : Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply) } }] });
    },
  });
  return { analyzer: new OpenAIAnalyzer(client, client, DEFAULT_MODEL_CONFIG), sent };
}

async function setup(answer: () => object | Response) {
  const services = await createTestServices();
  const { analyzer, sent } = fakeAI(answer);
  const storage = services.storage as FakeDatabaseStorage;
  services.groupInventoryService = new GroupInventoryService(storage, services.objectStorage, analyzer);
  const app = express();
  app.use(express.json());
  await registerRoutes(app, services);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) =>
    err instanceof ApiError
      ? res.status(err.status).json({ error: err.message, code: err.code })
      : res.status(500).json({ error: "Internal Server Error", code: "UNHANDLED" })
  );
  const api = request(app);
  const capture = async (count: number, context: Record<string, string> = {}) => {
    const session = await api.post("/api/capture-sessions").send({ title: "Group" }).expect(201);
    let upload = api.post(`/api/capture-sessions/${session.body.id}/batches`);
    for (let i = 0; i < count; i += 1) upload = upload.attach("photos", jpeg(i + 1), `angle-${i + 1}.jpg`);
    for (const [key, value] of Object.entries(context)) upload = upload.field(key, value);
    const { body } = await upload.expect(201);
    return { batchId: body.batch.id as string, photoIds: body.photos.map((photo: { id: string }) => photo.id) as string[] };
  };
  return { api, services, storage, sent, capture };
}

const keep = (proposal: GroupProposal, change: Partial<ConfirmedProposal> = {}): ConfirmedProposal[] =>
  proposal.items.map(({ id, name, description, category }) => ({ proposalId: id, name, description, category, contents: [], ...change }));

describe("parseGroupIdentification", () => {
  it("keeps one item with every supporting photo for overlapping views", () => {
    const { items } = parseGroupIdentification(answers.overlappingViews, 3);
    expect(items.map(({ name, photoIndexes, possiblySameAs }) => ({ name, photoIndexes, possiblySameAs }))).toEqual([
      { name: "Desk lamp", photoIndexes: [1, 0, 2], possiblySameAs: [] },
      { name: "Red book", photoIndexes: [2], possiblySameAs: [] },
    ]);
  });

  it("keeps a kit as one item with its components", () => {
    const { items, notes } = parseGroupIdentification(answers.kitWithAccessories, 2);
    expect(items).toHaveLength(1);
    expect(items[0].components).toEqual(["charger", "spare battery"]);
    expect(notes).toBe("The closed case may hold more.");
  });

  it("keeps two similar objects seen together as two items, without a warning", () => {
    const { items } = parseGroupIdentification(answers.similarObjects, 2);
    expect(items.map((item) => [item.position, item.possiblySameAs])).toEqual([["Left", []], ["Right", []]]);
  });

  it("flags same-named objects never seen together, and merges nothing", () => {
    const { items } = parseGroupIdentification(answers.possibleDoubleCount, 2);
    expect(items.map((item) => item.possiblySameAs)).toEqual([["p2"], ["p1"], []]);
  });

  it("carries uncertainty for a partly visible item and drops money", () => {
    const [item] = parseGroupIdentification(answers.partiallyVisible, 1).items;
    expect(item).toMatchObject({ partiallyVisible: true, confidence: 0.3, notes: "Only one end shows.", alternatives: ["Rope"] });
  });

  it("leaves out proposals no photo supports, says so, and cleans up references", () => {
    const { items, notes } = parseGroupIdentification(answers.unsupported, 2);
    expect(items.map(({ id, name, photoIndexes, possiblySameAs }) => ({ id, name, photoIndexes, possiblySameAs }))).toEqual([
      { id: "p1", name: "Real box", photoIndexes: [0, 1], possiblySameAs: ["p2"] },
      { id: "p2", name: "Similar crate", photoIndexes: [1], possiblySameAs: ["p1"] },
    ]);
    expect(notes).toBe("2 AI suggestions were left out: not visible in any photo.");
    expect(items[0]).not.toHaveProperty("price");
  });

  it("reads boxes per photo, clamps them to the photo, and drops unusable ones", () => {
    const [item] = parseGroupIdentification(answers.locatedObject, 3).items;
    expect(item.photoIndexes).toEqual([1, 0, 2]);
    expect(item.boxes).toEqual([null, { left: 0.1, top: 0.2, width: 0.2, height: 0.8 }, null]);
    for (const boxes of [undefined, null, "x", [], { "1": "x" }, { "1": [1, 2, 3] }, { "1": [0, 0, null, 9] }]) {
      expect(parseGroupIdentification({ items: [{ name: "A", photos: [1], boxes }] }, 1).items[0].boxes).toEqual([null]);
    }
  });

  it("rejects an answer without a list, but accepts an empty one", () => {
    expect(() => parseGroupIdentification({}, 1)).toThrow("unexpected response shape");
    expect(parseGroupIdentification({ items: [] }, 1)).toEqual({ items: [], notes: null });
  });
});

describe("group inventory workflow", () => {
  const password = process.env.INVENTORY_PASSWORD;
  beforeEach(() => {
    delete process.env.INVENTORY_PASSWORD;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    if (password !== undefined) process.env.INVENTORY_PASSWORD = password;
    vi.restoreAllMocks();
  });

  it("proposes once with Terra, stores the proposal, and creates no items", async () => {
    const { api, storage, sent, capture } = await setup(() => answers.overlappingViews);
    const { batchId, photoIds } = await capture(3, { location: "Garage", container: "Blue bin" });

    const [first, second] = await Promise.all([
      api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200),
      api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200),
    ]);
    const later = await api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200);
    const read = await api.get(`/api/capture-batches/${batchId}/group`).expect(200);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ model: "gpt-6.1-terra", max_completion_tokens: 10000 });
    expect(sent[0].messages[0].content.map((part) => part.type)).toEqual(["image_url", "image_url", "image_url", "text"]);
    expect(first.body.proposal).toMatchObject({ model: "gpt-6.1-terra", promptVersion: GROUP_PROMPT_VERSION });
    expect(first.body.proposal.items[0].photoIds).toEqual([photoIds[1], photoIds[0], photoIds[2]]);
    for (const other of [second, later, read]) expect(other.body.proposal).toEqual(first.body.proposal);
    expect(read.body.context).toEqual({ location: "Garage", container: "Blue bin" });
    expect(await storage.getItems()).toEqual([]);

    // The AI's proposal is not presented as the owner's context elsewhere
    const photos = (await api.get("/api/photos").expect(200)).body;
    expect(photos[0].context).toEqual({ location: "Garage", container: "Blue bin" });
  });

  it("creates only confirmed items and separates the owner's statements from AI observations", async () => {
    const { api, services, storage, capture } = await setup(() => ({
      items: [...answers.kitWithAccessories.items, { ...answers.partiallyVisible.items[0], id: 2 }, { ...answers.overlappingViews.items[1], id: 3, photos: [2] }],
    }));
    const { batchId, photoIds } = await capture(2, { location: "Garage", container: "Blue bin" });
    const { proposal } = (await api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200)).body as { proposal: GroupProposal };
    const [drill, , book] = keep(proposal);

    const { body } = await api
      .post(`/api/capture-batches/${batchId}/group-items`)
      .send({ items: [{ ...drill, contents: ["charger", "12 drill bits"] }, { ...book, name: "Atlas", description: "Red atlas." }] })
      .expect(201);

    const [savedDrill, savedBook] = body.items as InventoryItem[];
    expect(savedDrill).toMatchObject({
      name: "Cordless drill",
      location: "Garage › Blue bin",
      notes: "Contents: charger, 12 drill bits",
      tags: ["synthetic"],
      valuation: null,
      imageUrls: photoIds.map((id) => `/objects/photos/${id}.jpg`),
    });
    expect(Object.entries(savedDrill.userAssertions!).map(([field, a]) => [field, a.source])).toEqual([
      ["name", "user"],
      ["location", "batch_context"],
      ["notes", "user"],
    ]);
    // "spare battery" was seen by the AI but never confirmed
    expect(savedDrill.identification!.group).toMatchObject({
      observed: { name: "Cordless drill", components: ["charger", "spare battery"] },
      confirmed: { contents: ["charger", "12 drill bits"] },
    });
    expect(savedBook).toMatchObject({ name: "Atlas", tags: [], notes: null, identification: { group: { observed: { name: "Red book" } } } });
    expect(savedBook.userAssertions).toHaveProperty("description");
    expect(savedBook.userAssertions).not.toHaveProperty("category");

    const { itemPhotos, photos } = await storage.getEvidenceSnapshot();
    expect(itemPhotos.filter((link) => link.itemId === savedDrill.id).map((link) => link.photoId)).toEqual(photoIds);
    expect(itemPhotos.filter((link) => link.itemId === savedBook.id).map((link) => link.photoId)).toEqual([photoIds[1]]);
    expect(await storage.getItems()).toHaveLength(2);

    // Deleting an item leaves the original photos and the other item alone
    await api.delete(`/api/items/${savedDrill.id}`).expect(200);
    expect((await storage.getEvidenceSnapshot()).photos).toEqual(photos);
    expect(await services.objectStorage.read(photos[0].objectPath)).toEqual(jpeg(1));
    expect(await services.objectStorage.read(photos[1].objectPath)).toEqual(jpeg(2));
    expect(await storage.getItem(savedBook.id)).toBeDefined();
  });

  it("saves the owner's chosen picture first and refuses one from another photo", async () => {
    const { api, storage, capture } = await setup(() => ({ items: [{ ...answers.locatedObject.items[0], photos: [2, 1] }] }));
    const { batchId, photoIds } = await capture(3);
    const { proposal } = (await api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200)).body as { proposal: GroupProposal };
    const save = (picture: object) => api.post(`/api/capture-batches/${batchId}/group-items`).send({ items: keep(proposal, { picture } as Partial<ConfirmedProposal>) });
    const box = { left: 0.1, top: 0.2, width: 0.2, height: 0.8 };

    await save({ photoId: photoIds[2], box }).expect(400);
    await save({ photoId: photoIds[0], box: { ...box, left: 0.9 } }).expect(400);
    expect(await storage.getItems()).toEqual([]);

    const { body } = await save({ photoId: photoIds[0], box }).expect(201);
    expect(body.items[0].imageUrls).toEqual([photoIds[0], photoIds[1]].map((id) => `/objects/photos/${id}.jpg`));
    expect(body.items[0].identification.group).toMatchObject({ photoIds: [photoIds[0], photoIds[1]], picture: { photoId: photoIds[0], box } });
  });

  it("backs up the proposal, items, and shared photos in an archive that verifies", async () => {
    const { api, services, capture } = await setup(() => answers.similarObjects);
    const { batchId } = await capture(2, { location: "Shelf" });
    const { proposal } = (await api.post(`/api/capture-batches/${batchId}/group-proposal`)).body;
    await api.post(`/api/capture-batches/${batchId}/group-items`).send({ items: keep(proposal) }).expect(201);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "group-backup-"));
    try {
      (services.objectStorage as FakeObjectStorageService).setLocalStorageDir(path.join(dir, "source"));
      const { body } = await api
        .get("/api/backup")
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          res.on("end", () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const archivePath = path.join(dir, "backup.tar.gz");
      await fs.writeFile(archivePath, body);
      const { items, evidence } = await verifyBackupArchive({ archivePath, restoreUploadsDir: path.join(dir, "restored") });

      expect(items).toHaveLength(2);
      expect(evidence.captureBatches[0].context).toMatchObject({ location: "Shelf", groupProposal: { items: [{ id: "p1" }, { id: "p2" }] } });
      expect(evidence.itemPhotos).toHaveLength(3);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("saves a group once, however often or concurrently it is confirmed", async () => {
    const { api, storage, capture } = await setup(() => answers.similarObjects);
    const { batchId } = await capture(2);
    const { proposal } = (await api.post(`/api/capture-batches/${batchId}/group-proposal`)).body;
    const save = (items: ConfirmedProposal[]) => api.post(`/api/capture-batches/${batchId}/group-items`).send({ items });

    const responses = await Promise.all([save(keep(proposal)), save(keep(proposal)), save(keep(proposal))]);
    const again = await save(keep(proposal)).expect(200);
    const changed = await save(keep(proposal, { name: "Other" })).expect(409);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(again.body.alreadySaved).toBe(true);
    expect(changed.body).toEqual({ code: "ALREADY_CONFIRMED", error: "This group was already saved as 2 items. Edit them in your inventory." });
    expect((await storage.getItems()).map((item) => item.name)).toEqual(["Blue mug", "Blue mug"]);
    expect((await storage.getEvidenceSnapshot()).itemPhotos).toHaveLength(3);
  });

  it("finishes photo links if an earlier save was interrupted", async () => {
    const { api, storage, capture } = await setup(() => answers.similarObjects);
    const { batchId } = await capture(2);
    const { proposal } = (await api.post(`/api/capture-batches/${batchId}/group-proposal`)).body;
    vi.spyOn(storage, "linkPhotos").mockRejectedValueOnce(new Error("connection lost"));

    await api.post(`/api/capture-batches/${batchId}/group-items`).send({ items: keep(proposal) }).expect(500);
    await api.post(`/api/capture-batches/${batchId}/group-items`).send({ items: keep(proposal) }).expect(200);

    expect(await storage.getItems()).toHaveLength(2);
    expect((await storage.getEvidenceSnapshot()).itemPhotos).toHaveLength(3);
  });

  it("keeps the photos and allows a retry when the AI fails", async () => {
    let answer: () => object | Response = () =>
      Response.json({ error: { code: "insufficient_quota", type: "insufficient_quota" } }, { status: 429 });
    const { api, storage, capture } = await setup(() => answer());
    const { batchId } = await capture(1);

    const failed = await api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(502);
    expect(failed.body.code).toBe("GROUP_IDENTIFY_FAILED");
    expect(failed.body.error).toMatch(/credit.*Your photos are saved\.$/);
    expect((await storage.getEvidenceSnapshot()).photos).toHaveLength(1);

    answer = () => answers.partiallyVisible;
    await api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200);
  });

  it("rejects bad requests without calling the AI or saving anything", async () => {
    const { api, storage, sent, capture } = await setup(() => answers.partiallyVisible);
    const five = await capture(5);
    await api.post(`/api/capture-batches/${five.batchId}/group-proposal`).expect(400);
    await api.get("/api/capture-batches/not-a-uuid/group").expect(404);
    await api.post("/api/capture-batches/00000000-0000-4000-8000-000000000000/group-proposal").expect(404);
    expect(sent).toHaveLength(0);

    const { batchId } = await capture(1);
    const item = { proposalId: "p1", name: "Cord", description: "", category: "Other", contents: [] };
    const save = (items: object[]) => api.post(`/api/capture-batches/${batchId}/group-items`).send({ items });
    expect((await save([item]).expect(409)).body.code).toBe("NOT_ANALYZED");
    await api.post(`/api/capture-batches/${batchId}/group-proposal`).expect(200);
    await save([]).expect(400);
    await save([{ ...item, name: " " }]).expect(400);
    await save([{ ...item, proposalId: "p9" }]).expect(400);
    await save([item, item]).expect(400);
    expect(await storage.getItems()).toEqual([]);
  });

  it("refuses single-item identification and valuation on group photos, without calling the AI", async () => {
    const { api, services, capture } = await setup(() => answers.partiallyVisible);
    const identify = vi.spyOn(services.analyzer, "identify");
    const estimate = vi.spyOn(services.analyzer, "estimateValue");
    const { batchId } = await capture(1);
    const { proposal } = (await api.post(`/api/capture-batches/${batchId}/group-proposal`)).body;
    const { items } = (await api.post(`/api/capture-batches/${batchId}/group-items`).send({ items: keep(proposal) })).body;

    for (const action of ["identify", "estimate-value"]) {
      const { body } = await api.post(`/api/items/${items[0].id}/${action}`).expect(409);
      expect(body.code).toBe("GROUP_PHOTOS");
    }
    expect(identify).not.toHaveBeenCalled();
    expect(estimate).not.toHaveBeenCalled();
  });

  // Needs PostgreSQL on this machine; see aiWorkflow.spec.ts for why CI skips it
  const databaseUrl = process.env.CI ? undefined : process.env.DATABASE_URL_TEST;
  it.skipIf(!databaseUrl)("saves once in PostgreSQL under concurrent confirmation", async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    const storage = await DatabaseStorage.create().finally(() => {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    });
    try {
      const objects = new FakeObjectStorageService();
      const service = new GroupInventoryService(storage, objects, fakeAI(() => answers.similarObjects).analyzer);
      const now = new Date().toISOString();
      const session = await storage.createCaptureSession({ title: "Group", createdAt: now });
      const batch = await storage.createCaptureBatch({ sessionId: session.id, context: { location: "Shelf" }, createdAt: now });
      for (const marker of [1, 2]) {
        const path = `photos/${batch.id}-${marker}.jpg`;
        await objects.save(path, jpeg(marker));
        await storage.createPhoto({ batchId: batch.id, objectPath: `/objects/${path}`, sha256: "0".repeat(64), bytes: 89, mimeType: "image/jpeg", source: "batch_upload", createdAt: new Date(Date.now() + marker).toISOString() });
      }
      const { proposal } = await service.propose(batch.id);
      const results = await Promise.all([1, 2, 3, 4].map(() => service.confirm(batch.id, keep(proposal!))));

      expect(results.filter((result) => !result.alreadySaved)).toHaveLength(1);
      await expect(service.confirm(batch.id, keep(proposal!).slice(0, 1))).rejects.toMatchObject({ code: "ALREADY_CONFIRMED" });
      const view = await service.getGroup(batch.id);
      expect(view.context).toEqual({ location: "Shelf" });
      expect(view.savedItems.map((item) => item.location)).toEqual(["Shelf", "Shelf"]);
      const links = (await storage.getEvidenceSnapshot()).itemPhotos.filter((link) => view.savedItems.some((item) => item.id === link.itemId));
      expect(links).toHaveLength(3);
      for (const item of view.savedItems) await storage.deleteItem(item.id);
    } finally {
      await storage.close();
    }
  });
});

describe("collections", () => {
  const SHELF = "Lake Street / Living room / Bookcase / Shelf 1";
  const post = (api: Awaited<ReturnType<typeof setup>>["api"], markers: number[], fields: Record<string, string>) => {
    let upload = api.post("/api/collections");
    for (const marker of markers) upload = upload.attach("photos", jpeg(marker), `view-${marker}.jpg`);
    for (const [key, value] of Object.entries(fields)) upload = upload.field(key, value);
    return upload;
  };
  const list = async (api: Awaited<ReturnType<typeof setup>>["api"]) => (await api.get("/api/collections").expect(200)).body as Collection[];

  it("saves four photos as one record, in order and unchanged, without AI or items", async () => {
    // Every photo gets the same timestamp, so only the recorded order can be right
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T12:00:00Z") });
    try {
      const { api, services, storage, sent } = await setup(() => answers.similarObjects);
      const saved = (await post(api, [3, 1, 4, 2], { location: ` ${SHELF} `, container: "BIN-014", description: "Travel books" }).expect(201)).body as Collection;

      // Rows can come back in any order when timestamps tie
      const snapshot = await storage.getEvidenceSnapshot();
      vi.spyOn(storage, "getEvidenceSnapshot").mockResolvedValue({ ...snapshot, photos: [...snapshot.photos].reverse() });
      const [collection, ...others] = await list(api);

      expect(others).toEqual([]);
      expect(collection).toEqual(saved);
      expect(collection).toMatchObject({ location: SHELF, container: "BIN-014", description: "Travel books", items: [], identification: "none" });
      expect(collection.photos.map((photo) => photo.originalFilename)).toEqual(["view-3.jpg", "view-1.jpg", "view-4.jpg", "view-2.jpg"]);
      for (const [index, marker] of [[0, 3], [1, 1], [2, 4], [3, 2]]) {
        expect((await services.objectStorage.read(collection.photos[index].objectPath)).equals(jpeg(marker))).toBe(true);
      }
      expect(await storage.getItems()).toEqual([]);
      expect(sent).toHaveLength(0);

      // Filed, so not waiting to be sorted, but still available among all photos
      expect((await api.get("/api/photos?unassigned=true")).body).toEqual([]);
      const all = (await api.get("/api/photos")).body;
      expect(all).toHaveLength(4);
      expect(all[0].context).toEqual({ location: SHELF, container: "BIN-014" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("needs a location and 1 to 4 images, and stores nothing otherwise", async () => {
    const { api, storage } = await setup(() => answers.similarObjects);
    expect((await post(api, [1], {}).expect(400)).body.error).toBe("Required");
    expect((await post(api, [1], { location: "  " }).expect(400)).body.error).toBe("Enter a location");
    await post(api, [], { location: "Garage" }).expect(400);
    await post(api, [1, 2, 3, 4, 5], { location: "Garage" }).expect(400);
    await post(api, [1], { location: "Garage" }).attach("photos", Buffer.from("not an image"), "notes.txt").expect(400);
    expect(await storage.getEvidenceSnapshot()).toEqual({ sessions: [], batches: [], photos: [], itemPhotos: [] });
  });

  it("does not become a collection when a photo could not be stored, and keeps what arrived", async () => {
    const { api, storage } = await setup(() => answers.similarObjects);
    const create = storage.createPhoto.bind(storage);
    vi.spyOn(storage, "createPhoto").mockImplementationOnce(create).mockRejectedValueOnce(new Error("connection lost"));
    await post(api, [1, 2], { location: "Garage" }).expect(500);
    expect(await list(api)).toEqual([]);
    expect((await api.get("/api/photos?unassigned=true")).body).toHaveLength(1);
  });

  it("identifies items later from the same photos and stays a collection", async () => {
    const { api, storage, sent } = await setup(() => answers.similarObjects);
    const { id, photos } = (await post(api, [1, 2, 3, 4], { location: "Garage", description: "Mugs" }).expect(201)).body as Collection;

    const { proposal, context } = (await api.post(`/api/capture-batches/${id}/group-proposal`).expect(200)).body;
    expect(context).toEqual({ location: "Garage" });
    expect(sent).toHaveLength(1);
    expect((await list(api))[0]).toMatchObject({ description: "Mugs", identification: "proposed", items: [] });

    await api.post(`/api/capture-batches/${id}/group-items`).send({ items: keep(proposal, { name: "My mug" }) }).expect(201);
    const [collection] = await list(api);
    expect(collection).toMatchObject({ location: "Garage", description: "Mugs", identification: "saved" });
    expect(collection.items.map((item) => item.name)).toEqual(["My mug", "My mug"]);
    expect(collection.photos.map((photo) => photo.id)).toEqual(photos.map((photo) => photo.id));
    expect((await storage.getEvidenceSnapshot()).photos).toHaveLength(4);

    // Removing an item never removes the collection or its photos
    await api.delete(`/api/items/${collection.items[0].id}`).expect(200);
    expect((await list(api))[0].photos).toHaveLength(4);
    expect((await list(api))[0].items).toHaveLength(1);
  });

  it("corrects the details without touching photos, their order, or the AI's list", async () => {
    const { api, services, sent } = await setup(() => answers.similarObjects);
    const { id, photos, savedAt } = (await post(api, [2, 1], { location: "Garge", container: "BIN-1", description: "Mugs" }).expect(201)).body as Collection;
    await api.post(`/api/capture-batches/${id}/group-proposal`).expect(200);
    const edit = (change: object) => api.patch(`/api/collections/${id}`).send(change);

    const edited = (await edit({ location: " Garage ", container: "" }).expect(200)).body as Collection;
    expect(edited).toEqual({ id, photos, savedAt, location: "Garage", container: null, description: "Mugs", items: [], identification: "proposed" });
    expect((await list(api))[0]).toEqual(edited);
    expect((await services.objectStorage.read(photos[0].objectPath)).equals(jpeg(2))).toBe(true);
    const { proposal, context } = (await api.get(`/api/capture-batches/${id}/group`)).body;
    expect(context).toEqual({ location: "Garage" });
    expect(proposal.items).toHaveLength(2);
    expect(sent).toHaveLength(1);

    await edit({ location: " " }).expect(400);
    await edit({ photoIds: [] }).expect(400);
    await api.patch("/api/collections/00000000-0000-4000-8000-000000000000").send({ location: "X" }).expect(404);
    expect((await list(api))[0]).toEqual(edited);
  });

  it("moves items made from a collection with it, except any the owner placed elsewhere", async () => {
    const { api, storage } = await setup(() => answers.similarObjects);
    const { id } = (await post(api, [1, 2], { location: "Garge", container: "BIN-1" }).expect(201)).body as Collection;
    const { proposal } = (await api.post(`/api/capture-batches/${id}/group-proposal`)).body;
    const { items } = (await api.post(`/api/capture-batches/${id}/group-items`).send({ items: keep(proposal) }).expect(201)).body;
    await api.patch(`/api/items/${items[0].id}`).send({ fields: { location: "Kitchen" } }).expect(200);
    await api.patch(`/api/collections/${id}`).send({ location: "Garage" }).expect(200);
    expect((await storage.getItem(items[0].id))!.location).toBe("Kitchen");
    expect(await storage.getItem(items[1].id)).toMatchObject({ location: "Garage › BIN-1", userAssertions: { location: { source: "batch_context" } } });
  });

  it("lists places in use, latest first, once each, with every container's last location", async () => {
    const { api, storage } = await setup(() => answers.similarObjects);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T12:00:00Z") });
    try {
      const next = () => vi.setSystemTime(Date.now() + 60_000);
      const first = (await post(api, [1], { location: "Attic", container: "BIN-1" })).body as Collection;
      next();
      await post(api, [2], { location: "Garage", container: "bin-1" });
      next();
      await post(api, [3], { location: "garage" });
      next();
      // PostgreSQL's own timestamp format
      await storage.createItem({ name: "Lamp", description: "", category: "Other", imageUrl: "/objects/items/a.jpg", barcodeData: "x", location: "Shed › Tray" });
      expect((await api.get("/api/places").expect(200)).body).toEqual({
        locations: ["Shed", "garage", "Attic"],
        containers: [{ id: "Tray", location: "Shed" }, { id: "bin-1", location: "Garage" }],
      });
      // A correction counts as the latest use
      next();
      await api.patch(`/api/collections/${first.id}`).send({ location: "Loft" }).expect(200);
      expect((await api.get("/api/places")).body.containers[0]).toEqual({ id: "BIN-1", location: "Loft" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves a small upright copy for browsing and leaves the original and the backup alone", async () => {
    const { api, services } = await setup(() => answers.similarObjects);
    // Stored sideways with a rotation tag, as phones do
    const original = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#2f5fa8" } })
      .withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
    const { photos } = (await api.post("/api/collections").field("location", "Garage").attach("photos", original, "phone.jpg").attach("photos", jpeg(1), "unreadable.jpg").expect(201)).body as Collection;
    const read = vi.spyOn(services.objectStorage, "read");
    const get = (path: string) => api.get(path).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });

    const small = await get(`${photos[0].objectPath}?size=small`).expect(200).expect("Content-Type", /webp/);
    expect(await sharp(small.body).metadata()).toMatchObject({ format: "webp", width: 600, height: 1200 });
    expect((await sharp(small.body).metadata()).exif).toBeUndefined();
    expect(small.body.length).toBeLessThan(original.length);

    read.mockClear();
    expect((await get(`${photos[0].objectPath}?size=small`)).body.equals(small.body)).toBe(true);
    expect(read).not.toHaveBeenCalledWith(photos[0].objectPath);

    expect((await get(photos[0].objectPath).expect(200)).body.equals(original)).toBe(true);
    // One that can't be shrunk is served as it is
    expect((await get(`${photos[1].objectPath}?size=small`).expect(200)).body.equals(jpeg(1))).toBe(true);

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "preview-backup-"));
    try {
      (services.objectStorage as FakeObjectStorageService).setLocalStorageDir(path.join(dir, "source"));
      const archivePath = path.join(dir, "backup.tar.gz");
      await fs.writeFile(archivePath, (await get("/api/backup").expect(200)).body);
      const { manifest } = await verifyBackupArchive({ archivePath, restoreUploadsDir: path.join(dir, "restored") });
      expect(manifest.images.map((image) => image.objectPath).sort()).toEqual(photos.map((photo) => photo.objectPath).sort());
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("serves originals if the image library or the disk fails, and never damages a photo", async () => {
    const { services } = await setup(() => answers.similarObjects);
    const objects = services.objectStorage;
    const original = await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#2f5fa8" } }).jpeg().toBuffer();
    await objects.save("photos/a.jpg", original);
    const quiet = [vi.spyOn(console, "error").mockImplementation(() => undefined), vi.spyOn(console, "warn").mockImplementation(() => undefined)];
    try {
      const broken = new PreviewService(objects, () => Promise.reject(new Error("wrong platform")));
      expect(await broken.small("/objects/photos/a.jpg")).toBeNull();
      expect(await broken.small("/objects/photos/a.jpg")).toBeNull();
      expect(quiet[0]).toHaveBeenCalledTimes(1);

      const save = vi.spyOn(objects, "save").mockRejectedValueOnce(new Error("ENOSPC"));
      const previews = new PreviewService(objects);
      const unsaved = await previews.small("/objects/photos/a.jpg");
      expect((await sharp(unsaved!).metadata()).format).toBe("webp");
      save.mockRestore();
      // A copy cut short by a full disk is replaced
      await objects.save("previews/600/photos/a.jpg.webp", unsaved!.subarray(0, 100));
      expect((await previews.small("/objects/photos/a.jpg"))!.equals(unsaved!)).toBe(true);
      expect((await objects.read("/objects/photos/a.jpg")).equals(original)).toBe(true);
    } finally {
      quiet.forEach((spy) => spy.mockRestore());
    }
  });

  it("leaves ordinary groups and batches out of the list", async () => {
    const { api, capture } = await setup(() => answers.similarObjects);
    await capture(2, { location: "Garage" });
    expect(await list(api)).toEqual([]);
    expect((await api.get("/api/photos?unassigned=true")).body).toHaveLength(2);
  });

  it("backs up a collection that has no items, and the archive verifies", async () => {
    const { api, services } = await setup(() => answers.similarObjects);
    const saved = (await post(api, [2, 1, 4, 3], { location: SHELF, container: "BIN-014", description: "Books" }).expect(201)).body as Collection;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "collection-backup-"));
    try {
      (services.objectStorage as FakeObjectStorageService).setLocalStorageDir(path.join(dir, "source"));
      const { body } = await api.get("/api/backup").buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      }).expect(200);
      const archivePath = path.join(dir, "backup.tar.gz");
      await fs.writeFile(archivePath, body);
      const { items, evidence } = await verifyBackupArchive({ archivePath, restoreUploadsDir: path.join(dir, "restored") });
      expect(items).toEqual([]);
      expect(evidence.photos).toHaveLength(4);
      expect(evidence.captureBatches[0].context).toEqual({
        location: SHELF,
        container: "BIN-014",
        collection: { description: "Books", photoIds: saved.photos.map((photo) => photo.id), savedAt: saved.savedAt },
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  const databaseUrl = process.env.CI ? undefined : process.env.DATABASE_URL_TEST;
  it.skipIf(!databaseUrl)("saves, lists, and identifies a collection in PostgreSQL", async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    const storage = await DatabaseStorage.create().finally(() => {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    });
    try {
      const objects = new FakeObjectStorageService();
      const photos = new PhotoService(storage, objects);
      const groups = new GroupInventoryService(storage, objects, fakeAI(() => answers.similarObjects).analyzer);
      const saved = await photos.createCollection([3, 1, 2].map((n) => ({ buffer: jpeg(n), originalFilename: `${n}.jpg` })), { location: SHELF, description: "Books" });
      const find = async () => (await photos.listCollections()).find((collection) => collection.id === saved.id);
      expect(await find()).toEqual(saved);
      const moved = await photos.updateCollection(saved.id, { location: `Moved ${saved.id}`, container: `BOX ${saved.id}` });
      expect(moved).toEqual({ ...saved, location: `Moved ${saved.id}`, container: `BOX ${saved.id}` });
      expect((await photos.listPlaces()).containers).toContainEqual({ id: `BOX ${saved.id}`, location: `Moved ${saved.id}` });

      const { proposal } = await groups.propose(saved.id);
      const { items } = await groups.confirm(saved.id, keep(proposal!));
      expect(await find()).toMatchObject({ photos: saved.photos, description: "Books", identification: "saved" });
      expect((await find())!.items).toHaveLength(2);
      for (const item of items) await storage.deleteItem(item.id);
    } finally {
      await storage.close();
    }
  });
});
