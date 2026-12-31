import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { buildPdfs } from "../extension/pages";
import type { Capture } from "../extension/store";

// Node draws nothing, so a stand-in canvas records the text and sizes each picture by its quality: 1 MB at full quality, every character 20 dots wide.
let printed: string[];

beforeEach(() => {
  printed = [];
  const context = {
    measureText: (text: string) => ({ width: text.length * 20 }),
    fillText: (text: string) => printed.push(text),
    fillRect() {},
    drawImage() {},
    strokeRect() {},
  };
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext = () => context;
      convertToBlob = async ({ quality }: { quality: number }) =>
        new Blob([new Uint8Array(quality * 1_000_000)]);
    },
  );
  vi.stubGlobal("createImageBitmap", async () => ({ width: 100, height: 100, close() {} }));
});
afterEach(() => vi.unstubAllGlobals());

const capture = (change: Partial<Capture> = {}): Capture => ({
  id: "c1",
  caseId: null,
  kind: "refund_policy",
  url: "https://example.com/refunds",
  title: "Refunds",
  takenAt: 0,
  note: "",
  image: new Blob(),
  scale: 1,
  ...change,
});

it("lowers the picture quality until every PDF fits in the room left, and says so when none does", async () => {
  const groups = [[capture()], [capture(), capture()]];
  const size = async (room: number) =>
    (await buildPdfs(groups, room)).reduce((sum, pdf) => sum + pdf.length, 0);
  expect(await size(4_500_000)).toBeGreaterThan(2_760_000);
  const squeezed = await size(2_000_000);
  expect(squeezed).toBeGreaterThan(1_950_000);
  expect(squeezed).toBeLessThanOrEqual(2_000_000);
  await expect(size(1_000_000)).rejects.toThrow("Stripe takes 4.5 MB for one dispute.");
});

it("prints every line of a note, and marks an address it has to cut", async () => {
  await buildPdfs(
    [[capture({ note: `First line\n${"b".repeat(75)} Second line`, url: "a".repeat(400) })]],
    4_500_000,
  );
  expect(printed.slice(1, 7)).toEqual([
    "First line",
    "b".repeat(75),
    "Second line",
    "a".repeat(75),
    "a".repeat(75),
    `${"a".repeat(62)}… (shortened)`,
  ]);
});

it("prints the cover letter as the first page, and refuses one that takes more than a page", async () => {
  await buildPdfs([[capture()], [capture()]], 4_500_000, "We shipped it.\n\nIt arrived.");
  expect(printed.filter((line) => line === "We shipped it." || line === "Refund policy")).toEqual([
    "We shipped it.",
    "Refund policy",
    "Refund policy",
  ]);
  await expect(buildPdfs([[capture()]], 4_500_000, "Line\n".repeat(60))).rejects.toThrow(
    "The cover letter is longer than one page.",
  );
});
