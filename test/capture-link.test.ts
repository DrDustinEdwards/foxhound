import { expect, it } from "vitest";

import { captureUpload } from "~/lib/disputes/capture-link";

it("posts a capture as the dispute page's own upload: its kind, its name, and its bytes", async () => {
  const form = captureUpload({
    id: "f1",
    kind: "refund_policy",
    name: "Refund policy.pdf",
    base64: btoa("%PDF-1.4\n\xff\xd8"),
  });
  expect([form.get("intent"), form.get("kind")]).toEqual(["upload_file", "refund_policy"]);
  const file = form.get("file") as File;
  expect([file.name, file.type]).toEqual(["Refund policy.pdf", "application/pdf"]);
  expect(Buffer.from(await file.arrayBuffer()).toString("latin1")).toBe("%PDF-1.4\n\xff\xd8");
});
