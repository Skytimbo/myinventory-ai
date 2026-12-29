import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { loadModelConfig } from "../aiModels";
import { OpenAIAnalyzer } from "../analyzer";
import { ItemService } from "../itemService";
import { FakeDatabaseStorage, FakeObjectStorageService } from "../services";
import { DatabaseStorage, type IStorage } from "../storage";

/**
 * Identification by one model followed by valuation by another, through the
 * real SDK, analyzer, and ItemService. OpenAI is a stubbed fetch, so nothing is
 * sent. Also runs against PostgreSQL on this machine when DATABASE_URL_TEST is
 * set. Not in CI: its PostgreSQL runs in a container, whose address
 * DatabaseStorage correctly refuses as non-local.
 */

const databaseUrl = process.env.CI ? undefined : process.env.DATABASE_URL_TEST;

type Reply = { status?: number; body: object };

const mug = (name: string): Reply => ({
  body: { name, description: "Glazed mug", category: "Kitchen", tags: ["mug"], confidence: 0.95, uncertaintyNotes: "Unsigned base" },
});
const worth: Reply = {
  body: {
    status: "estimated",
    marketability: "marketable",
    marketabilityReason: "Common",
    low: 5,
    likely: 12,
    high: 20,
    confidence: "medium",
    rationale: "Used mug",
    missingInformation: [],
    scope: "item",
    assumptions: ["visible_condition_only"],
  },
};
const noCredit: Reply = { status: 429, body: { code: "credit_balance_exhausted", type: "insufficient_quota" } };

async function withPostgres(run: (storage: IStorage) => Promise<void>) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  try {
    const storage = await DatabaseStorage.create();
    try {
      await run(storage);
    } finally {
      await storage.close();
    }
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

async function runWorkflow(storage: IStorage, env: Record<string, string>, expected: { identify: string; valuation: string }) {
  const sent: Array<{ model: string; prompt: string }> = [];
  let next: Reply = noCredit;
  const client = new OpenAI({
    apiKey: "test-key",
    baseURL: "https://openai.invalid/v1",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      sent.push({ model: body.model, prompt: JSON.stringify(body.messages[0].content.filter((part: { type: string }) => part.type === "text")) });
      return next.status
        ? Response.json({ error: next.body }, { status: next.status })
        : Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(next.body) } }] });
    },
  });
  const objects = new FakeObjectStorageService();
  await objects.save("items/workflow.jpg", Buffer.from("synthetic-image"));
  const service = new ItemService(storage, objects, new OpenAIAnalyzer(client, client, loadModelConfig(env)));
  const { id } = await storage.createItem({
    name: "Untitled Item",
    description: "",
    category: "Uncategorized",
    tags: [],
    imageUrl: "/objects/items/workflow.jpg",
    imageUrls: ["/objects/items/workflow.jpg"],
    barcodeData: `WORKFLOW-${Date.now()}`,
  });

  try {
    next = mug("Ceramic mug");
    await service.identifyItem(id);
    expect(await storage.getItem(id)).toMatchObject({
      name: "Ceramic mug",
      identification: { model: expected.identify },
      valuation: null,
    });

    // The valuation model works from the saved identification
    next = worth;
    await service.estimateValue(id);
    expect(sent[1].prompt).toContain("Ceramic mug");
    expect(sent[1].prompt).toContain("Unsigned base");
    expect(await storage.getItem(id)).toMatchObject({
      name: "Ceramic mug",
      identification: { model: expected.identify },
      valuation: { model: expected.valuation, status: "estimated", low: "5.00", likely: "12.00", high: "20.00", staleAt: null },
    });

    // The user's correction survives re-identification, and the old estimate goes stale
    await service.editItem(id, { fields: { name: "Artist mug" } });
    next = mug("Coffee cup");
    await service.identifyItem(id);
    const reviewed = await storage.getItem(id);
    expect(reviewed).toMatchObject({
      name: "Artist mug",
      userAssertions: { name: { source: "user" } },
      identification: { suggestions: { name: "Coffee cup" } },
      valuation: { model: expected.valuation, staleAt: expect.any(String) },
    });

    // A billing failure changes nothing and does not try another model
    next = noCredit;
    await expect(service.estimateValue(id)).rejects.toMatchObject({ status: 429 });
    expect(await storage.getItem(id)).toEqual(reviewed);

    next = worth;
    await service.estimateValue(id);
    expect((await storage.getItem(id))?.valuation?.staleAt).toBeNull();
    expect(sent[4].prompt).toContain("Artist mug");
    expect(sent.map(({ model }) => model)).toEqual([
      expected.identify,
      expected.valuation,
      expected.identify,
      expected.valuation,
      expected.valuation,
    ]);
  } finally {
    await service.deleteItem(id);
  }
}

describe("identify → review → estimate workflow", () => {
  const defaults = { identify: "gpt-6.1-terra", valuation: "gpt-6-luna" };

  it("uses Terra, then Luna, by default", () => runWorkflow(new FakeDatabaseStorage(), {}, defaults));

  it("uses the configured models instead", () =>
    runWorkflow(
      new FakeDatabaseStorage(),
      { AI_IDENTIFY_MODEL: "gpt-6-luna", AI_VALUATION_MODEL: "gpt-6.1-terra" },
      { identify: "gpt-6-luna", valuation: "gpt-6.1-terra" }
    ));

  it.skipIf(!databaseUrl)("keeps both models' results in PostgreSQL", () =>
    withPostgres((storage) => runWorkflow(storage, {}, defaults))
  );
});
