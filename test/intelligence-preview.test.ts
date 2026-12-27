import { expect, it, vi } from "vitest";

import { getIntelligencePreview } from "~/lib/marketing/intelligence-preview.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

vi.mock("~/db", async (original) => ({
  ...(await original<typeof import("~/db")>()),
  getDb: () => createInMemoryDb().db,
}));

it("the sample pages count the same at-risk customers in the bands and the narrative", async () => {
  const { bands, dashboard } = await getIntelligencePreview({} as Env, Date.now());
  const atRisk = bands.find((b) => b.band === "at_risk")?.customerCount;
  expect(dashboard.narrative).toContain(`at risk across ${atRisk} customers.`);
});
