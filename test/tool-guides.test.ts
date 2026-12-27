import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

const BLOG = join(__dirname, "../content/blog");

it("no blog post names a person or an employer", () => {
  const posts = readdirSync(BLOG).filter((name) => name.endsWith(".md"));
  expect(posts.length).toBeGreaterThan(0);
  for (const post of posts) {
    expect(readFileSync(join(BLOG, post), "utf8"), post).not.toMatch(/edwards|university/i);
  }
});
