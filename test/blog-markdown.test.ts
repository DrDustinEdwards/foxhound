import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/sqlite-proxy";

import type { Db } from "~/db";
import * as schema from "~/db/schema";
import { BLOG_DIAGRAMS } from "~/lib/blog/diagrams";
import { renderPostBody } from "~/lib/blog/markdown.server";
import { DECLINE_CATEGORIES } from "~/lib/constants";
import { classifyDecline } from "~/lib/recovery/decline";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// An empty-D1 stand-in: renderPostBody only reads the db for ::postlink.
function emptyDb(): Db {
  return drizzle(async () => ({ rows: [] }), { schema }) as unknown as Db;
}

describe("renderPostBody", () => {
  it("assigns ids to h2/h3 headings and returns a matching TOC", async () => {
    const { html, toc } = await renderPostBody(
      emptyDb(),
      "## First Section\n\nBody.\n\n### A Subsection\n\nMore.",
    );
    expect(toc).toEqual([
      { level: 2, text: "First Section", id: "first-section" },
      { level: 3, text: "A Subsection", id: "a-subsection" },
    ]);
    expect(html).toContain('id="first-section"');
    expect(html).toContain('id="a-subsection"');
  });

  function diagram(slug: string): string {
    return `:::figure{src="/diagrams/${slug}-light-1x1.svg" dark="/diagrams/${slug}-dark-1x1.svg" alt="Diagram"}\n:::`;
  }

  it("inlines each diagram as one figure, with its title and description", async () => {
    for (const slug of Object.keys(BLOG_DIAGRAMS)) {
      const { html } = await renderPostBody(emptyDb(), diagram(slug));
      expect(html, slug).toContain(
        `<figure class="blog-diagram" role="img" aria-labelledby="${slug}-title" aria-describedby="${slug}-desc">`,
      );
      expect(html, slug).toContain(`<title id="${slug}-title">`);
      expect(html, slug).toContain(`<desc id="${slug}-desc">`);
      expect(html, slug).toContain("<svg ");
      expect(html, slug).not.toContain("<img");
      expect(html, slug).not.toContain("<style");
      expect(html, slug).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    for (const slug of ["nrr-calculation", "recovery-vs-smart-retries"]) {
      const withdrawn = await renderPostBody(emptyDb(), diagram(slug));
      expect(withdrawn.html, slug).not.toContain("blog-diagram");
      expect(withdrawn.html, slug).not.toContain("<img");
    }
    await expect(renderPostBody(emptyDb(), diagram("not-a-diagram"))).rejects.toThrow(
      /not a diagram this site draws/,
    );
    await expect(renderPostBody(emptyDb(), "![x](https://example.com/a.png)")).rejects.toThrow(
      /not an image this site serves/,
    );
  });

  function categoryGroups(svg: string): Map<string, string> {
    const parts = svg.split('<g data-category="').slice(1);
    return new Map(parts.map((part) => [part.slice(0, part.indexOf('"')), part]));
  }

  it("draws each category's recovery steps as the engine schedules them", () => {
    const timeline = categoryGroups(BLOG_DIAGRAMS["dunning-sequence-timeline"]!);
    const flowchart = categoryGroups(BLOG_DIAGRAMS["recovery-sequence"]!);
    for (const groups of [timeline, flowchart]) {
      expect([...groups.keys()].sort()).toEqual([...DECLINE_CATEGORIES].sort());
    }
    for (const category of DECLINE_CATEGORIES) {
      const schedule = RECOVERY_SCHEDULES[category];
      const marks = [
        ...timeline
          .get(category)!
          .matchAll(/data-hours="(\d+)"><circle[^>]*\/><use href="#tl-(retry|email)"/g),
      ];
      const expected = schedule.map((s) => ({
        retry: isRetryStep(s.stepType),
        hours: s.offsetHours,
      }));
      expect(
        marks.map((m) => ({ retry: m[2] === "retry", hours: Number(m[1]) })),
        category,
      ).toEqual(expected);
      const read = [
        ...flowchart.get(category)!.matchAll(/>(\d+h|D\d+)<tspan[^>]*>(retry|email)</g),
      ];
      expect(
        read.map((m) => ({
          retry: m[2] === "retry",
          hours: m[1]!.startsWith("D") ? Number(m[1]!.slice(1)) * 24 : Number.parseInt(m[1]!, 10),
        })),
        category,
      ).toEqual(expected);
    }
  });

  it("sorts each example decline code where the classifier does", () => {
    const groups = categoryGroups(BLOG_DIAGRAMS["decline-code-taxonomy"]!);
    expect([...groups.keys()].sort()).toEqual([...DECLINE_CATEGORIES].sort());
    for (const [category, part] of groups) {
      const codes = [...part.matchAll(/data-code="([a-z_]+)"/g)].map((m) => m[1]!);
      expect(codes.length, category).toBeGreaterThan(0);
      for (const code of codes) expect(classifyDecline(code), code).toBe(category);
    }
  });

  it("falls back to a visible <code> for an unresolved ::postlink, also at the start of a line and inside bold", async () => {
    const { html } = await renderPostBody(
      emptyDb(),
      "See ::postlink[some-other-post] for more.\n\n::postlink[a-post|Its name] starts this line.\n\n**::postlink[b-post]**",
    );
    expect(html).toBe(
      "<p>See <code>::postlink[some-other-post]</code> for more.</p>\n" +
        "<p><code>::postlink[a-post|Its name]</code> starts this line.</p>\n" +
        "<p><strong><code>::postlink[b-post]</code></strong></p>",
    );
  });

  it("lets a code name wrap after its underscores, and leaves a code block as written", async () => {
    const { html } = await renderPostBody(emptyDb(), "See `lost_card`.\n\n```\nlost_card\n```");
    expect(html).toContain("<code>lost_<wbr>card</code>");
    expect(html).toMatch(/<pre[\s\S]*lost_card[\s\S]*<\/pre>/);
  });

  it("links a post named in a :::faq answer", async () => {
    const db = drizzle(async () => ({ rows: [["stripe-recovery", "Stripe recovery"]] }), {
      schema,
    }) as unknown as Db;
    const { html } = await renderPostBody(
      db,
      ":::faq\nQ: Where next?\nA: The ::postlink[stripe-recovery|full recovery system] works upstream.\n:::",
    );
    expect(html).toContain(
      '<dd>The <a href="/blog/stripe-recovery">full recovery system</a> works upstream.</dd>',
    );
  });
});
