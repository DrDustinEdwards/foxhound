import { afterEach, expect, it, vi } from "vitest";

import type { Db } from "~/db";

const retrieve = vi.fn<(id: string) => Promise<{ size: number }>>();
vi.mock("~/lib/stripe/connection-client", () => ({
  reachConnection: async () => ({ files: { retrieve } }),
}));
vi.mock("~/lib/disputes/queries.server", () => ({ getConnectionCredential: async () => ({}) }));
const { captureOf } = await import("~/lib/disputes/capture.server");

type Detail = Parameters<typeof captureOf>[2];

const row = (fieldName: string, fieldValue: string, fromStripe: boolean) => ({
  fieldName,
  fieldValue,
  fromStripe,
});
const detail = (approval: unknown = null) =>
  ({
    dispute: {
      id: "d1",
      customerName: "Hannah Cole",
      amountCents: 12_900,
      currency: "usd",
      reason: "subscription_canceled",
      evidenceDeadline: null,
      state: "pending_review",
      stripeConnectionId: "c1",
    },
    evidence: [
      row("file_upload", "a1/d1/receipt/x.pdf", false),
      row("refund_policy", "file_1", true),
      row("product_description", "Maps", true),
    ],
    approval,
  }) as unknown as Detail;

const head = vi.fn(async () => ({ size: 1_000 }));
const env = { CAPTURE_EXTENSION_ID: "ext", EVIDENCE: { head } } as unknown as Env;
const used = async (d: Detail) => (await captureOf(env, {} as Db, d))?.dispute.used;

afterEach(() => vi.clearAllMocks());

it("counts the files Foxhound holds and the ones already at Stripe", async () => {
  retrieve.mockResolvedValue({ size: 2_000 });
  expect(await used(detail())).toBe(3_000);
  expect(retrieve.mock.calls).toEqual([["file_1"]]);
});

it("keeps the dispute page up when a size cannot be read, and reads none for a locked dispute", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  retrieve.mockRejectedValue(new Error("Stripe is down"));
  expect(await used(detail())).toBe(0);
  vi.clearAllMocks();
  expect(await used(detail({ id: "a1" }))).toBe(0);
  expect(head).not.toHaveBeenCalled();
});

it("sends the deadline only while the dispute can still take evidence", async () => {
  retrieve.mockResolvedValue({ size: 0 });
  const deadline = async (d: Detail) => (await captureOf(env, {} as Db, d))?.dispute.deadline;
  const due = new Date("2026-12-30T00:00:00Z");
  const dated = (approval: unknown) => {
    const d = detail(approval);
    return { ...d, dispute: { ...d.dispute, evidenceDeadline: due } };
  };
  expect(await deadline(dated(null))).toBe(due.toISOString());
  expect(await deadline(dated({ id: "ap1" }))).toBeNull();
});
