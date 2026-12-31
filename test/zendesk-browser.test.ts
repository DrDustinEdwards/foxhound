import { readFileSync } from "node:fs";

import type Database from "better-sqlite3";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { ENCRYPTION } from "./helpers/integrations";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";
import { addAccount, addFailedPayment, addStep } from "./helpers/seed";

// The Zendesk app (integrations/zendesk) in a real Chromium, against the real /api/v1. Zendesk's SDK is a stand-in that
// does what its proxy does: puts the installed key where the placeholder is.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
const { integrationApiReply } = await import("~/lib/integrations/api.server");
const { createIntegrationKey } = await import("~/lib/integrations/keys.server");

const APP = "https://1.apps.zdusercontent.test/";
const SDK = `window.ZAFClient = { init: () => ({
  on: (name, run) => (window.changed = run),
  invoke: (_name, size) => (window.asked = size.height),
  get: async () => ({ "ticket.requester": { email: window.requester } }),
  request: async (options) => {
    const { status, body } = await window.proxy(options.url, options.headers.Authorization, options.secure);
    if (status !== 200) throw { status };
    return JSON.parse(body);
  },
}) };
window.requester = "ada@example.com";`;

let browser: Browser;
let page: Page;
let sqlite: Database.Database;
let key: string;

beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
});
afterAll(() => browser?.close());

beforeEach(async () => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  addAccount(sqlite, { id: "acct_1" });
  addFailedPayment(sqlite, { customerEmail: "ada@example.com", amountCents: 2400 });
  for (const [type, hours] of [
    ["retry_early", 4],
    ["email_day1", 24],
    ["retry_day2", 48],
    ["email_day3", 72],
    ["email_day7", 168],
  ] as const)
    addStep(sqlite, "fp_1", type, hours);
  key = await createIntegrationKey(made.db, "acct_1", "Zendesk");
  const env = { ...ENCRYPTION, RATE_LIMITER: makeRateLimiterNamespace() } as unknown as Env;
  page = await browser.newPage();
  await page.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    return origin === new URL(APP).origin
      ? route.fulfill({
          body: readFileSync(new URL(`../integrations/zendesk/assets${pathname}`, import.meta.url)),
          contentType: { html: "text/html", css: "text/css", js: "text/javascript" }[
            pathname.split(".").at(-1)!
          ],
        })
      : pathname.startsWith("/line/")
        ? route.fulfill({ body: "", contentType: "image/png" })
        : route.fulfill({ body: SDK, contentType: "text/javascript" });
  });
  await page.exposeFunction("proxy", async (url: string, auth: string, secure: boolean) => {
    const response = await integrationApiReply(
      new Request(url, {
        headers: { Authorization: secure ? auth.replace("{{setting.key}}", key) : auth },
      }),
      env,
      new URL(url),
    );
    return { status: response.status, body: await response.text() };
  });
});

const card = () => page.locator("#card");

it("shows the requester's payments with a link to each, and follows a change of requester", async () => {
  await page.goto(`${APP}iframe.html`);
  await expect.poll(() => card().innerText()).toContain("$24.00 failed payment");
  expect(await card().locator("img").getAttribute("src")).toContain("/line/soft/PFailed-r4h");
  expect(await card().innerText()).toContain("Next: card retry");
  expect(await card().locator("a").getAttribute("href")).toMatch(/^https:\/\//);
  // A narrower panel wraps the words, and the frame has to follow.
  await page.setViewportSize({ width: 160, height: 600 });
  await expect
    .poll(() =>
      page.evaluate(`window.asked === document.getElementById("card").offsetHeight + "px"`),
    )
    .toBe(true);
  await page.evaluate(`window.requester = "new@example.com"; window.changed()`);
  await expect.poll(() => card().innerText()).toContain("No failed payment");
  await page.evaluate(`window.requester = null; window.changed()`);
  await expect.poll(() => card().innerText()).toContain("no email address");
});

it("says when the key is refused", async () => {
  key = "fox_api_wrong";
  await page.goto(`${APP}iframe.html`);
  await expect.poll(() => card().innerText()).toContain("did not accept the key");
});
