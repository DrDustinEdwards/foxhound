import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build, type Rolldown } from "vite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// The extension's Firefox build in a real Firefox, for what differs there: the sidebar, the page that stands in for a
// worker, and the way a dispute page reaches the extension (app/lib/disputes/capture-port.ts, extension/page-link.ts).
// Playwright's Firefox installs no extensions, so this speaks Marionette, the protocol built into Firefox. FIREFOX names
// the browser where it is not on the path; the CI image carries one.

const ID = "extension@foxhoundapp.com";
const BUTTON = "#extension_foxhoundapp_com-BAP, #extension_foxhoundapp_com-browser-action";
const WINDOW = 'Services.wm.getMostRecentWindow("navigator:browser")';
const MARIONETTE_PORT = 20_000 + (process.pid % 10_000);

/** The page's half, over the site's own openCapturePort. */
const DISPUTE_SCRIPT = `
  import { openCapturePort } from "~/lib/disputes/capture-port";
  window.heard = [];
  function link() {
    const port = openCapturePort("", {
      message(m) {
        window.heard.push("ready" in m ? "ready" : m.file.name + " " + atob(m.file.base64).slice(0, 5));
        if (m.file) port.postMessage({ type: "saved", id: m.file.id });
      },
      closed() { window.heard.push("closed"); setTimeout(link, 100); },
    });
    window.tell = (start) => port.postMessage({ type: "dispute", start, held: [], dispute:
      { id: "d1", label: "Hannah Cole", amount: "$129.00", reason: "subscription_canceled", deadline: null, used: 0 } });
    window.tell(false);
  }
  link();`;

const out = mkdtempSync(join(tmpdir(), "extension-firefox-"));
const profile = mkdtempSync(join(tmpdir(), "firefox-profile-"));
let server: Server;
let origin: string;
let firefox: ChildProcess;
let socket: Socket;
let received = Buffer.alloc(0);
let sent = 0;
const waiting = new Map<number, (error: { message: string } | null, value: unknown) => void>();

function read(chunk: Buffer) {
  received = Buffer.concat([received, chunk]);
  for (;;) {
    const colon = received.indexOf(":");
    const end = colon + 1 + Number(received.subarray(0, colon));
    if (colon < 0 || received.length < end) return;
    const answer = JSON.parse(received.subarray(colon + 1, end).toString());
    received = received.subarray(end);
    if (!Array.isArray(answer)) continue;
    const [, id, error, value] = answer;
    waiting.get(id)?.(error, value);
  }
}

function send<T = unknown>(command: string, parameters: object = {}): Promise<T> {
  const text = JSON.stringify([0, ++sent, command, parameters]);
  return new Promise((resolve, reject) => {
    waiting.set(sent, (error, value) =>
      error ? reject(new Error(error.message)) : resolve(value as T),
    );
    socket.write(`${Buffer.byteLength(text)}:${text}`);
  });
}

/** Runs in the page, or with `chrome` in the browser itself. */
async function run<T = unknown>(script: string, context: "content" | "chrome" = "content") {
  await send("Marionette:SetContext", { value: context });
  const { value } = await send<{ value: T }>("WebDriver:ExecuteScript", { script, args: [] });
  await send("Marionette:SetContext", { value: "content" });
  return value;
}

async function openTab(url: string) {
  const { handle } = await send<{ handle: string }>("WebDriver:NewWindow", { type: "tab" });
  await send("WebDriver:SwitchToWindow", { handle, focus: true });
  await send("WebDriver:Navigate", { url });
  return handle;
}

async function click(xpath: string) {
  const { value } = await send<{ value: Record<string, string> }>("WebDriver:FindElement", {
    using: "xpath",
    value: xpath,
  });
  await send("WebDriver:ElementClick", { id: Object.values(value)[0] });
}

const SLOWEST = { timeout: 20_000 };
const text = () => run<string>("return document.body.innerText");
const heard = () => run<string[]>("return window.heard");

beforeAll(async () => {
  execFileSync(process.execPath, [
    "scripts/build-extension.mjs",
    "--firefox",
    "--dev",
    "--out",
    out,
  ]);
  const built = (await build({
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "~": join(import.meta.dirname, "../app") } },
    plugins: [
      {
        name: "dispute-page",
        resolveId: (id) => (id === "dispute-page" ? id : null),
        load: (id) => (id === "dispute-page" ? DISPUTE_SCRIPT : null),
      },
    ],
    build: { write: false, rolldownOptions: { input: "dispute-page" } },
  })) as Rolldown.RolldownOutput;
  server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/disputes/d1"
        ? `<!doctype html><title>Dispute</title><script type="module">${built.output[0].code}</script>`
        : "<!doctype html><title>Cancellation policy</title>Cancel at any time.",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;

  writeFileSync(join(profile, "user.js"), `user_pref("marionette.port", ${MARIONETTE_PORT});`);
  firefox = spawn(
    process.env.FIREFOX ?? "firefox",
    ["--headless", "--marionette", "--no-remote", "--profile", profile],
    // The browser's own window, for the toolbar icon.
    { stdio: "ignore", env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" } },
  );
  await vi.waitFor(
    () =>
      new Promise((resolve, reject) => {
        socket = connect(MARIONETTE_PORT, "127.0.0.1", () => resolve(true));
        socket.on("error", reject);
      }),
    { timeout: 40_000, interval: 250 },
  );
  socket.on("data", read);
  await send("WebDriver:NewSession");
  await send("Addon:Install", { path: out, temporary: true });
}, 90_000);

afterAll(() => {
  socket?.destroy();
  firefox?.kill();
  server?.close();
  rmSync(out, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

it("captures a page into the sidebar, hands the file to the dispute page, and links again after a stop", async () => {
  const dispute = await openTab(`${origin}/disputes/d1`);
  await expect.poll(heard, SLOWEST).toEqual(["ready"]);
  await run("window.tell(true)");

  await openTab(`${origin}/cancel`);
  await run(
    `${WINDOW}.document.querySelector("${BUTTON}").querySelector("toolbarbutton").click()`,
    "chrome",
  );
  const sidebar = () =>
    run(
      `const { isOpen, currentID } = ${WINDOW}.SidebarController; return isOpen && currentID`,
      "chrome",
    );
  await expect.poll(sidebar, SLOWEST).toBe("extension_foxhoundapp_com-sidebar-action");

  const host = await run<string>(
    `return WebExtensionPolicy.getByID("${ID}").mozExtensionHostname`,
    "chrome",
  );
  await openTab(`moz-extension://${host}/panel.html`);
  await expect.poll(text, SLOWEST).toContain("What this shows");
  await click("//option[starts-with(., 'Cancellation policy')]");
  await click("//button[. = 'Save']");
  await expect.poll(text, SLOWEST).toContain("Captured");
  await click("//button[contains(., 'Add to dispute')]");
  await expect.poll(text, SLOWEST).toContain("In Foxhound");

  await send("WebDriver:SwitchToWindow", { handle: dispute, focus: true });
  expect((await heard()).at(-1)).toBe("Cancellation policy.pdf %PDF-");

  // Firefox stops an idle extension, and the page opens a new port.
  await run(`WebExtensionPolicy.getByID("${ID}").extension.terminateBackground()`, "chrome");
  await expect.poll(async () => (await heard()).slice(-2), SLOWEST).toEqual(["closed", "ready"]);

  // An update replaces the extension under the open page.
  const before = (await heard()).length;
  await run(
    `const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
     return AddonManager.getAddonByID("${ID}").then((addon) => addon.reload())`,
    "chrome",
  );
  await expect
    .poll(async () => (await heard()).slice(before).slice(-2), SLOWEST)
    .toEqual(["closed", "ready"]);
}, 90_000);
