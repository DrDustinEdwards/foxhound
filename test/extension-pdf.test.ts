import { expect, it } from "vitest";

import { pdfOfPages } from "../extension/pdf";

it("points every cross-reference at its object, with one upright Letter page for each picture", () => {
  const picture = { jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), width: 1700, height: 2200 };
  const pdf = Buffer.from(pdfOfPages([picture, picture])).toString("latin1");

  const table = Number(/startxref\n(\d+)/.exec(pdf)![1]);
  expect(pdf.slice(table, table + 4)).toBe("xref");
  const offsets = [...pdf.slice(table).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  expect(offsets).toHaveLength(8);
  offsets.forEach((at, i) => expect(pdf.slice(at)).toMatch(new RegExp(`^${i + 1} 0 obj\n`)));
  expect(pdf.match(/\/MediaBox \[0 0 612 792\]/g)).toHaveLength(2);
  expect(pdf).toContain("/Kids [3 0 R 6 0 R] /Count 2");
});
