import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import Home, { loader } from "~/routes/home";
import { action as generateEmailSample } from "~/routes/marketing/generate-email-sample";

type HomeProps = { loaderData: { siteUrl: string; blogPosts: Post[] } };
interface Post {
  slug: string;
  title: string;
  excerpt: string;
  tags: string[];
  featured: boolean;
}

const POSTS: Post[] = [
  {
    slug: "a-featured",
    title: "The featured one",
    excerpt: "About the featured one.",
    tags: ["decline-codes"],
    featured: true,
  },
  { slug: "b-latest", title: "Latest", excerpt: "", tags: [], featured: false },
  { slug: "c-second", title: "Second", excerpt: "", tags: [], featured: false },
];

function render(blogPosts: Post[] = POSTS): string {
  const Page = Home as unknown as (props: HomeProps) => React.ReactElement;
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: createElement(Page, {
          loaderData: {
            siteUrl: "https://foxhoundapp.com",
            blogPosts,
            latestPosts: blogPosts,
          } as HomeProps["loaderData"],
        }),
      },
    ],
    { initialEntries: ["/"] },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("the home loader", () => {
  it("a database error drops the blog strip, never the page", async () => {
    const failing = {
      prepare() {
        throw new Error("D1 unavailable");
      },
      batch() {
        throw new Error("D1 unavailable");
      },
    };
    const data = await loader({
      context: actionContext({ DB: failing } as unknown as Env),
      request: new Request("https://foxhoundapp.com/"),
      params: {},
    } as unknown as Parameters<typeof loader>[0]);
    expect(data.blogPosts).toEqual([]);
    expect(render([])).not.toContain("From the blog");
  });

  it("draws each post as one linked row with its topic, title, and summary", () => {
    const html = render();
    const row = html.slice(
      html.indexOf('href="/blog/a-featured"'),
      html.indexOf('href="/blog/b-latest"'),
    );
    expect(row).toContain("Decline Codes");
    expect(row).toContain("The featured one");
    expect(row).toContain("About the featured one.");
    expect(html.match(/href="\/blog\/[abc]-/g)).toHaveLength(3);
  });
});

describe("the home page's last sections", () => {
  const html = render();

  it("opens the first question and leaves the rest closed", () => {
    expect(
      html.match(/<details[^>]*name="home-faq"[^>]*>/g)?.map((d) => d.includes("open")),
    ).toEqual([true, false, false, false, false, false, false]);
  });

  it("shows each post's summary and no tag", () => {
    expect(html).toContain("About the featured one.");
    expect(html).not.toContain("failed payments</div>");
  });

  it("closes on the last 30 days and the fee", () => {
    expect(html).toContain("your last 30 days of failed payments and disputes");
    expect(html).toContain("You pay 20% of what comes back");
  });
});

describe("blogStripCards", async () => {
  const { blogStripCards } = await import("~/lib/marketing/blog-strip");
  const p = (slug: string) => ({ slug });

  it("puts the featured post first and drops it from the latest", () => {
    expect(blogStripCards(p("f"), [p("a"), p("f"), p("b"), p("c")]).map((x) => x.slug)).toEqual([
      "f",
      "a",
      "b",
    ]);
  });

  it("takes the three most recent when nothing is featured", () => {
    expect(blogStripCards(null, [p("a"), p("b"), p("c"), p("d")]).map((x) => x.slug)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

function actionContext(env: Env) {
  return {
    get(key: unknown) {
      if (key === cloudflareContext) return { env, ctx: {} as ExecutionContext };
      throw new Error("unexpected context key");
    },
  };
}

describe("the email sample generation route", () => {
  const generate = (env: Env, body: BodyInit, headers?: HeadersInit) =>
    generateEmailSample({
      request: new Request("https://foxhoundapp.com/marketing/generate-email-sample", {
        method: "POST",
        body,
        headers,
      }),
      context: actionContext(env),
      params: {},
    } as unknown as Parameters<typeof generateEmailSample>[0]) as Promise<{
      data: unknown;
      init?: { status?: number };
    }>;
  const soft = () => {
    const form = new FormData();
    form.set("category", "soft");
    return form;
  };

  it("reports a failed generation instead of passing a canned email off as generated", async () => {
    const limiter = {
      idFromName: (name: string) => name,
      get: () => ({ hit: async () => ({ ok: true, retryAfterSeconds: 0 }) }),
    };
    const result = await generate({ RATE_LIMITER: limiter } as unknown as Env, soft());
    expect(result.data).toEqual({ error: true });
    expect(result.init?.status).toBe(503);
  });

  it("refuses when the limiter is down, so no model call goes out unmetered", async () => {
    const called = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
    await expect(generate({ ANTHROPIC_API_KEY: "k" } as unknown as Env, soft())).rejects.toThrow();
    expect(called).not.toHaveBeenCalled();
    called.mockRestore();
  });

  it("over the rate limit, answers { error: true } with 429", async () => {
    const limiter = {
      idFromName: (name: string) => name,
      get: () => ({ hit: async () => ({ ok: false, retryAfterSeconds: 60 }) }),
    };
    const result = await generate({ RATE_LIMITER: limiter } as unknown as Env, soft());
    expect(result.data).toEqual({ error: true });
    expect(result.init?.status).toBe(429);
  });

  it("a body that is not a form is refused with a 400, not an unhandled 500", async () => {
    await expect(
      generate({} as Env, "not a multipart body", {
        "content-type": "multipart/form-data; boundary=broken",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
