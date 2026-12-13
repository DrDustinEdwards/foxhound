import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parsePostSource } from "~/lib/carrel/source";

const EM_DASH = "\u2014";
const EN_DASH = "\u2013";
const ROOT = join(__dirname, "..");
const SQL = readFileSync(join(ROOT, "drizzle/migrations/0112_public_tool_guides.sql"), "utf8");

const EXPECTED = [
  {
    file: "2026-12-10-fix-a-confusing-stripe-statement-descriptor.md",
    slug: "fix-a-confusing-stripe-statement-descriptor",
    at: Date.UTC(2026, 11, 10, 12),
    links: ["/tools/statement-descriptor", "/blog/stripe-billing-descriptor"],
  },
  {
    file: "2026-12-11-answer-a-stripe-subscription-canceled-dispute.md",
    slug: "answer-a-stripe-subscription-canceled-dispute",
    at: Date.UTC(2026, 11, 11, 12),
    links: ["/tools/chargeback-rebuttal-letter", "/blog/chargeback-rebuttal-letter"],
  },
  {
    file: "2026-12-12-dunning-emails-for-each-decline-category.md",
    slug: "dunning-emails-for-each-decline-category",
    at: Date.UTC(2026, 11, 12, 12),
    links: ["/tools/dunning-email-sequence", "/blog/dunning-email-sequence"],
  },
  {
    file: "2026-12-13-look-up-a-stripe-decline-code.md",
    slug: "look-up-a-stripe-decline-code",
    at: Date.UTC(2026, 11, 13, 12),
    links: ["/decline-codes", "/blog/stripe-decline-codes"],
  },
];

describe("public tool guides", () => {
  it("publishes four posts on four consecutive days, with the tool and the older post linked", () => {
    const files = readdirSync(join(ROOT, "content/blog"))
      .filter((name) => name.endsWith(".md"))
      .sort();
    expect(files).toEqual(EXPECTED.map((post) => post.file));
    for (const post of EXPECTED) {
      const parsed = parsePostSource(readFileSync(join(ROOT, "content/blog", post.file), "utf8"), {
        author: "Foxhound",
      });
      const body = parsed.body.replace(/^\n/, "");
      expect(parsed.slug).toBe(post.slug);
      expect(parsed.author).toBe("Foxhound");
      expect(parsed.title).not.toContain(EM_DASH);
      expect(body).not.toContain(EM_DASH);
      expect(body).not.toContain(EN_DASH);
      expect(body.toLowerCase()).not.toContain("edwards");
      expect(body.toLowerCase()).not.toContain("university");
      for (const link of post.links) expect(body).toContain(link);
      const hash = createHash("sha256").update(body).digest("hex");
      expect(SQL).toContain(`${post.slug} body sha256 ${hash}`);
      expect(SQL).toContain(String(post.at));
    }
  });
});
