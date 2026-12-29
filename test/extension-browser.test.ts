/// <reference types="chrome" />
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type BrowserContext, type CDPSession, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

import { CAPTURE_PORT, type CaptureFile } from "~/lib/disputes/capture-link";

// The capture extension (extension/) in a real Chromium: its toolbar icon, its panel, and the port it shares with the
// dispute page. The dispute page here is a stand-in that speaks the page's half (app/components/capture-evidence.tsx).

/** DEV_KEY's id (scripts/build-extension.mjs). */
const EXTENSION = "cpmgpeaacdgiddkagiegehhnelimjmdi";

const DISPUTE_PAGE = `<title>Dispute</title><button>Capture evidence</button><script>
  window.files = [];
  const port = chrome.runtime.connect("${EXTENSION}", { name: "${CAPTURE_PORT}" });
  const tell = (start) => port.postMessage({ type: "dispute", start, held: location.search === "?held" ? ["cancellation_policy"] : [], dispute:
    { id: "d1", label: "Hannah Cole", amount: "$129.00", reason: "subscription_canceled", deadline: null, used: 0 } });
  port.onMessage.addListener((m) => {
    if (!m.file) return;
    window.files.push(m.file);
    if (location.search === "?silent") return;
    port.postMessage(location.search === "?refuse"
      ? { type: "refused", id: m.file.id, message: "Upload failed." }
      : { type: "saved", id: m.file.id });
  });
  tell(false);
  document.querySelector("button").onclick = () => tell(true);
</script>`;

const POLICY_PAGE = `<title>Cancellation policy</title><body style="margin:0;background:#fff">Cancel at any time.`;

/** A page shows nothing until its stylesheet lands. */
const LOADING_PAGE = `<title>Refund policy</title><link rel="stylesheet" href="/late.css"><body>Refunds in 30 days.`;

const out = mkdtempSync(join(tmpdir(), "extension-"));
/** Chrome puts off a page's picture work on a busy machine: 7 seconds were measured with eight of these runs at once. */
const SLOWEST = { timeout: 20_000 };

let server: Server;
let sendStyles: () => void;
let origin: string;
let context: BrowserContext;
let cdp: CDPSession;

beforeAll(async () => {
  execFileSync(process.execPath, ["scripts/build-extension.mjs", "--dev", "--out", out]);
  server = createServer((request, response) => {
    if (request.url === "/late.css") {
      response.setHeader("content-type", "text/css");
      sendStyles = () => response.end();
      return;
    }
    response.setHeader("content-type", "text/html");
    if (request.url === "/loading") response.end(LOADING_PAGE);
    else response.end(request.url?.startsWith("/disputes/") ? DISPUTE_PAGE : POLICY_PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  context = await chromium.launchPersistentContext("", {
    // The headless shell runs no extensions.
    channel: process.env.PW_CHROMIUM ? undefined : "chromium",
    executablePath: process.env.PW_CHROMIUM,
    args: [
      `--disable-extensions-except=${out}`,
      `--load-extension=${out}`,
      // Extensions.triggerAction, the toolbar icon's click.
      "--enable-unsafe-extension-debugging",
    ],
  });
  if (!context.serviceWorkers().length) await context.waitForEvent("serviceworker");
  context.setDefaultTimeout(SLOWEST.timeout);
  cdp = await context.browser()!.newBrowserCDPSession();
}, 60_000);

afterAll(async () => {
  await context?.close();
  server?.close();
  rmSync(out, { recursive: true, force: true });
});

/** How many pictures the extension holds. */
const pictures = (panel: Page) =>
  panel.evaluate(async () => {
    const open = indexedDB.open("foxhound-evidence");
    await new Promise((done) => (open.onsuccess = done));
    const count = open.result.transaction("captures").objectStore("captures").count();
    await new Promise((done) => (count.onsuccess = done));
    open.result.close();
    return count.result;
  });

/** Clicks the toolbar icon on `page` and waits for what the panel then shows: its picture, or `notice`. */
async function capture(page: Page, panel: Page, shows = "What this shows", notice = false) {
  const before = await pictures(panel);
  await page.bringToFront();
  const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] });
  const tab = targetInfos.find((t) => t.url === page.url());
  await cdp.send(
    "Extensions.triggerAction" as never,
    { id: EXTENSION, targetId: tab!.targetId } as never,
  );
  // An earlier picture may show the same words, and leaving the page would stop this one.
  if (!notice) await expect.poll(() => pictures(panel), SLOWEST).toBe(before + 1);
  await panel.getByText(shows, { exact: true }).waitFor();
  if (notice) expect(await pictures(panel)).toBe(before);
  await panel.bringToFront();
}

/** Discards the capture, and waits until it is gone: one left behind takes the next panel. */
async function discard(panel: Page) {
  await panel.getByRole("button", { name: "Discard" }).click();
  await panel.getByLabel("What this shows").waitFor({ state: "detached" });
}

/** The dispute open in the panel. */
const chosen = (panel: Page) =>
  panel.getByLabel("Dispute", { exact: true }).locator("option:checked").textContent();

async function openPanel(): Promise<Page> {
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${EXTENSION}/panel.html`);
  return panel;
}

async function drag(panel: Page, from: [number, number], to: [number, number]) {
  const box = (await panel.locator(".fx-picture").boundingBox())!;
  await panel.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height);
  await panel.mouse.down();
  await panel.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 3 });
  await panel.mouse.up();
}

const received = (page: Page) =>
  page.evaluate(() => (window as unknown as { files: CaptureFile[] }).files);

const shown = (panel: Page, text: string) => panel.getByText(text).count();

it("captures a page for a Foxhound dispute, keeps no covered detail, and hands over one PDF", async () => {
  const dispute = await context.newPage();
  await dispute.goto(`${origin}/disputes/d1`);
  await dispute.getByRole("button").click();
  const panel = await openPanel();
  await expect.poll(() => chosen(panel), SLOWEST).toBe("Hannah Cole");
  // The notice about a page Chrome does not allow goes once the merchant moves on.
  const settings = await context.newPage();
  await settings.goto("chrome://version");
  await capture(settings, panel, "Your browser does not allow a picture of this page.", true);
  await dispute.getByRole("button").click();
  await panel.getByRole("alert").waitFor({ state: "detached" });
  const policy = await context.newPage();
  await policy.goto(`${origin}/cancel`);
  await capture(policy, panel);
  await panel.getByText("Hide", { exact: true }).click();
  await drag(panel, [0.1, 0.1], [0.5, 0.5]);
  await panel.getByLabel("What this shows").selectOption("cancellation_policy");
  await panel.getByRole("button", { name: "Save" }).click();
  await panel.getByText("Captured", { exact: true }).waitFor();

  // The kept picture itself is black where the cover was, and white beside it.
  const pixels = await panel.locator(".fx-capture img").evaluate(async (img: HTMLImageElement) => {
    const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    const drawing = canvas.getContext("2d")!;
    drawing.drawImage(img, 0, 0);
    const at = (x: number, y: number) => [
      ...drawing.getImageData(x * canvas.width, y * canvas.height, 1, 1).data,
    ];
    return { covered: at(0.3, 0.3), beside: at(0.8, 0.8) };
  });
  expect(pixels).toEqual({ covered: [0, 0, 0, 255], beside: [255, 255, 255, 255] });

  await panel.getByRole("button", { name: "Add to dispute" }).click();
  await panel.getByText("In Foxhound").waitFor();
  // The picture is still on this computer, so it can still be removed from it.
  await panel.getByRole("button", { name: "Remove Cancellation policy" }).waitFor();
  const files = await received(dispute);
  expect(files.map((f) => [f.kind, f.name])).toEqual([
    ["cancellation_policy", "Cancellation policy.pdf"],
  ]);
  expect(atob(files[0]!.base64).slice(0, 8)).toBe("%PDF-1.4");
  await panel.close();
  await dispute.close();
}, 90_000);

it("asks for another click on a page that shows nothing yet", async () => {
  const panel = await openPanel();
  const loading = await context.newPage();
  await loading.goto(`${origin}/loading`, { waitUntil: "commit" });
  await loading.getByText("Refunds in 30 days.").waitFor({ state: "attached" });
  await capture(
    loading,
    panel,
    "This page is still loading. Once you can see it, click the Foxhound icon again.",
    true,
  );
  expect(await shown(panel, "What this shows")).toBe(0);
  sendStyles();
  await loading.waitForLoadState();
  await capture(loading, panel);
  await discard(panel);
  await panel.close();
  await loading.close();
}, 90_000);

it("tries again when the page has not reached the screen", async () => {
  // Chrome's own refusal, which it gives now and then on a busy machine.
  await context.serviceWorkers()[0]!.evaluate(() => {
    const real = chrome.tabs.captureVisibleTab;
    let refusals = 2;
    chrome.tabs.captureVisibleTab = ((...args: Parameters<typeof real>) =>
      refusals--
        ? Promise.reject(new Error("Failed to capture tab: image readback failed"))
        : ((chrome.tabs.captureVisibleTab = real), real(...args))) as typeof real;
  });
  const panel = await openPanel();
  const policy = await context.newPage();
  await policy.goto(`${origin}/cancel`);
  await capture(policy, panel);
  expect(await panel.getByRole("alert").count()).toBe(0);
  await discard(panel);
  await panel.close();
  await policy.close();
}, 90_000);

it("opens the dispute again when its page is closed, and shows why a file was refused", async () => {
  const dispute = await context.newPage();
  // The merchant came to the dispute from another page of the same tab.
  await dispute.goto(`${origin}/disputes/dashboard`);
  await dispute.evaluate(() => history.pushState(null, "", "/disputes/d1"));
  await dispute.getByRole("button").click();
  const panel = await openPanel();
  const policy = await context.newPage();
  await policy.goto(`${origin}/account`);
  await capture(policy, panel);
  await panel.getByLabel("What this shows").selectOption("service_documentation");
  await panel.getByRole("button", { name: "Save" }).click();
  await dispute.close();

  const reopened = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Add to dispute" }).click();
  await expect.poll(() => shown(panel, "In Foxhound"), SLOWEST).toBe(2);
  expect((await reopened).url()).toBe(`${origin}/disputes/d1`);
  await (await reopened).close();

  const refusing = await context.newPage();
  await refusing.goto(`${origin}/disputes/d1?refuse`);
  // The page says the dispute holds no files, so both are ready to send again.
  await expect.poll(() => shown(panel, "In Foxhound"), SLOWEST).toBe(0);
  // Chrome holds back the picture work of a page nobody can see, which a side panel never is.
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Add to dispute" }).click();
  await expect.poll(() => shown(panel, "Upload failed."), SLOWEST).toBe(2);
  await refusing.close();
  // The merchant uploaded one of them by hand.
  const uploaded = await context.newPage();
  await uploaded.goto(`${origin}/disputes/d1?held`);
  await expect.poll(() => shown(panel, "Upload failed."), SLOWEST).toBe(1);
  await uploaded.close();

  // A page that never answers: the merchant can take the files back.
  const silent = await context.newPage();
  await silent.goto(`${origin}/disputes/d1?silent`);
  await expect.poll(() => shown(panel, "In Foxhound"), SLOWEST).toBe(0);
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Add to dispute" }).click();
  await expect.poll(async () => (await received(silent)).length, SLOWEST).toBe(2);
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Stop adding" }).click();
  await expect.poll(() => shown(panel, "Captured"), SLOWEST).toBe(2);

  // A file that landed before its page could say so is not sent again.
  await panel.getByRole("button", { name: "Add to dispute" }).click();
  await expect.poll(async () => (await received(silent)).length, SLOWEST).toBe(4);
  await silent.close();
  const holding = await context.newPage();
  await holding.goto(`${origin}/disputes/d1?held`);
  await expect
    .poll(async () => (await received(holding)).map((f) => f.kind), SLOWEST)
    .toEqual(["service_documentation"]);
  await holding.close();

  // The refusal goes with its picture.
  const last = await context.newPage();
  await last.goto(`${origin}/disputes/d1?refuse`);
  await expect.poll(() => shown(panel, "In Foxhound"), SLOWEST).toBe(0);
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Add to dispute" }).click();
  await panel.getByRole("button", { name: "Try again" }).waitFor();
  expect(await shown(panel, "Upload failed.")).toBe(2);
  await panel
    .getByRole("button", { name: /^Remove (?!dispute)/ })
    .first()
    .click();
  await expect.poll(() => shown(panel, "Upload failed."), SLOWEST).toBe(1);
  await last.close();
  await panel.close();
}, 90_000);

it("makes one PDF for a dispute answered in Stripe, with a page kept for every dispute in it", async () => {
  const panel = await openPanel();
  await panel.getByRole("button", { name: "Add a Stripe dispute" }).click();
  await panel.getByLabel("Dispute reason in Stripe").selectOption("credit_not_processed");
  await panel.getByLabel("Customer or amount").fill("Sam");
  await panel.getByRole("button", { name: "Add dispute" }).click();
  await panel.getByRole("button", { name: "Download PDF" }).waitFor();
  const policy = await context.newPage();
  await policy.goto(`${origin}/refunds?token=secret`);
  await capture(policy, panel);
  await capture(policy, panel);
  await panel.getByText("New capture 1 of 2").waitFor();
  await panel.getByRole("button", { name: "Discard" }).click();
  await panel.getByText("New capture 1 of 2").waitFor({ state: "detached" });

  // A click that draws nothing leaves the crop as it was.
  await panel.getByText("Crop", { exact: true }).click();
  await drag(panel, [0.05, 0.05], [0.9, 0.9]);
  await drag(panel, [0.5, 0.5], [0.5, 0.5]);
  expect(await panel.locator('.fx-mark[data-tool="crop"]').count()).toBe(1);

  // The larger editor opens with the edits so far.
  await panel.getByText("Hide", { exact: true }).click();
  await drag(panel, [0.1, 0.1], [0.5, 0.5]);
  await panel.getByLabel("Note (optional)").fill("Shown at checkout.");
  await panel.setViewportSize({ width: 400, height: 800 });
  const opening = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Open larger" }).click();
  const larger = await opening;
  expect(await larger.getByLabel("Note (optional)").inputValue()).toBe("Shown at checkout.");
  await larger.locator('.fx-mark[data-tool="cover"]').waitFor();
  await larger.getByLabel("What this shows").selectOption("refund_policy");
  await larger.getByLabel("Keep for every dispute").check();
  await larger.getByRole("button", { name: "Save" }).click();
  await larger.getByRole("heading", { name: "Kept for every dispute" }).waitFor();
  await larger.close();
  await panel.bringToFront();
  await panel.getByRole("heading", { name: "Kept for every dispute" }).waitFor();

  // It is removed from its own list, not from inside one dispute.
  expect(await panel.getByRole("button", { name: /^Remove (?!dispute)/ }).count()).toBe(1);

  const download = panel.waitForEvent("download");
  await panel.getByRole("button", { name: "Download PDF" }).click();
  expect((await download).suggestedFilename()).toBe("Dispute evidence Sam.pdf");
  const kept = await panel.evaluate(async () => {
    const open = indexedDB.open("foxhound-evidence");
    await new Promise((done) => (open.onsuccess = done));
    const all = open.result.transaction("captures").objectStore("captures").getAll();
    await new Promise((done) => (all.onsuccess = done));
    return (all.result as { url: string }[]).map((c) => c.url);
  });
  expect(kept).toContain(`${origin}/refunds`);

  // It is in a dispute whose reason does not ask for it, too.
  await panel.getByRole("button", { name: "Add a Stripe dispute" }).click();
  await panel.getByLabel("Customer or amount").fill("Ada");
  await panel.getByRole("button", { name: "Add dispute" }).click();
  await expect.poll(() => chosen(panel), SLOWEST).toBe("Ada");
  await panel.getByRole("heading", { name: "Refund policy" }).waitFor();

  // With no dispute open, a page is for none until the merchant says which.
  await panel.getByLabel("Dispute", { exact: true }).selectOption({ label: "Choose one" });
  await expect.poll(() => chosen(panel), SLOWEST).toBe("Choose one");
  await capture(policy, panel, "Which dispute is this page for?");
  await panel.getByLabel("Which dispute is this page for?").selectOption({ label: "Ada" });
  await panel.getByLabel("What this shows").selectOption("customer_communication");
  await panel.getByRole("button", { name: "Save" }).click();
  await panel
    .getByRole("button", { name: /^Remove (?!dispute)/ })
    .nth(1)
    .waitFor();
  await panel.getByLabel("Dispute", { exact: true }).selectOption({ label: "Sam" });
  await expect
    .poll(() => panel.getByRole("button", { name: /^Remove (?!dispute)/ }).count(), SLOWEST)
    .toBe(1);
}, 90_000);

const badge = () => context.serviceWorkers()[0]!.evaluate(() => chrome.action.getBadgeText({}));

it("counts the days to the first deadline on the icon until the merchant is done", async () => {
  const panel = await openPanel();
  for (const [name, days] of [
    ["Later", 9],
    ["Sooner", 4],
  ] as const) {
    await panel.getByRole("button", { name: "Add a Stripe dispute" }).click();
    await panel.getByLabel("Customer or amount").fill(name);
    await panel.getByRole("button", { name: "Add dispute" }).click();
    await panel.locator("option:checked", { hasText: name }).waitFor({ state: "attached" });
    const due = new Date();
    due.setDate(due.getDate() + days);
    await panel.getByLabel("Respond by").fill(due.toLocaleDateString("sv-SE"));
    await panel.getByText(`${days} days left`).waitFor();
  }
  await expect.poll(badge, SLOWEST).toBe("4d");
  await panel.getByRole("button", { name: "Mark done" }).click();
  await expect.poll(badge, SLOWEST).toBe("9d");
  await panel.getByRole("button", { name: "Not done" }).click();
  await expect.poll(badge, SLOWEST).toBe("4d");
  for (const name of ["Sooner", "Later"]) {
    await panel.getByLabel("Dispute", { exact: true }).selectOption({ label: name });
    await panel.getByRole("button", { name: "Remove dispute" }).click();
    await panel.getByRole("button", { name: "Remove", exact: true }).click();
    await panel.locator("option", { hasText: name }).waitFor({ state: "detached" });
  }
  await expect.poll(badge, SLOWEST).toBe("");
  await panel.close();
}, 90_000);

it("makes no PDF while the cover letter has blanks", async () => {
  const panel = await openPanel();
  await panel.getByRole("button", { name: "Add a Stripe dispute" }).click();
  await panel.getByLabel("Dispute reason in Stripe").selectOption("credit_not_processed");
  await panel.getByLabel("Customer or amount").fill("Lee");
  await panel.getByRole("button", { name: "Add dispute" }).click();
  await panel.getByRole("button", { name: "Add a cover letter" }).click();
  await panel.getByRole("button", { name: "Next of 7 blanks" }).click();
  await panel.keyboard.type("$20.00");
  const letter = panel.getByLabel("Cover letter");
  expect(await letter.inputValue()).toContain("a charge of $20.00 on [charge date]");
  await panel.getByRole("button", { name: "Download PDF" }).click();
  await panel.getByText("The cover letter still has blanks.").waitFor();
  await letter.fill("The credit was issued on March 3, 2026.");
  // A new capture takes the panel while the merchant is still in the letter.
  const page = await context.newPage();
  await page.goto(`${origin}/refund-sent`);
  await capture(page, panel);
  await panel.getByLabel("What this shows").selectOption("uncategorized_file");
  await panel.getByRole("button", { name: "Save" }).click();
  expect(await letter.inputValue()).toBe("The credit was issued on March 3, 2026.");
  const download = panel.waitForEvent("download");
  await panel.getByRole("button", { name: "Download PDF" }).click();
  await download;
  await panel.close();
}, 90_000);

it("finds a decline code by either name, and never tells a customer that a card was reported stolen", async () => {
  const panel = await openPanel();
  await panel.getByText("Decline codes", { exact: true }).click();
  await panel.getByText("Showing all 44 codes.").waitFor();
  // One opens in place of the list, and the list comes back.
  const names = panel.locator(".fx-index button");
  expect(await names.count()).toBe(44);
  await names.getByText("Expired Card").click();
  await panel.getByRole("heading", { name: "Expired Card" }).waitFor();
  expect(await names.count()).toBe(0);
  await panel.getByRole("button", { name: "All codes" }).click();
  await expect.poll(() => names.count()).toBe(44);
  const search = panel.getByRole("searchbox");
  await search.fill("insufficient funds");
  await panel.getByRole("button", { name: "Copy reply" }).waitFor();
  // Nothing found leaves the list to choose from.
  await search.fill("zzzz");
  await panel.getByText("No decline code matches that.").waitFor();
  expect(await names.count()).toBe(44);
  await search.fill("stolen_card");
  await panel.getByText("Do not tell the customer the reason for this decline.").waitFor();
  const reply = await panel.locator(".fx-reply").innerText();
  expect(reply).toContain("did not go through");
  expect(reply).not.toMatch(/stolen|lost|fraud/i);
  // A code with no page on the site.
  await search.fill("authentication_required");
  await expect.poll(() => panel.locator(".fx-reply").innerText()).toContain("confirm it");
  // The bank wants a call, which a new card does not fix.
  await search.fill("call_issuer");
  await expect.poll(() => panel.locator(".fx-reply").innerText()).toContain("asked you to call");
  expect(await panel.locator(".fx-reply").innerText()).not.toContain("update link");
  await panel.close();
}, 90_000);
