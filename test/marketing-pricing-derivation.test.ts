import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

// /pricing's numbers are read from the engine constants, never typed: moving a constant moves the page.
vi.mock("~/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/constants")>()),
  RECOVERY_MATURITY_DAYS: 45,
}));

const { default: PricingPage, meta } = await import("~/routes/pricing");

function render(): string {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: createElement(PricingPage as never, {
          loaderData: { siteUrl: "https://example.com" },
        }),
      },
    ],
    { initialEntries: ["/pricing"] },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("/pricing follows the engine constants", () => {
  const html = render();

  it("the maturity window comes from RECOVERY_MATURITY_DAYS, in the bullet, the FAQ and the meta description", () => {
    expect(html).toContain(">No fee until a recovery has held for 45 days<");
    expect(html).toContain("recoveries you have held for 45 or more days");
    const tags = meta({ loaderData: { siteUrl: "https://example.com" } } as never);
    const description = tags.find((t) => (t as { name?: string }).name === "description") as
      | { content?: string }
      | undefined;
    expect(description?.content).toContain("held a recovery for 45 days");
  });
});
