import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ACCOUNT_SWITCH_URL } from "~/components/nav/account-switcher";
import { withSecurityHeaders } from "~/lib/http/content-security-policy";
import { buildAuditAuthorizeUrl } from "~/lib/stripe/connect";
import {
  appOAuthReturn,
  appOnboardingUrl,
  buildAppInstallUrl,
  INSTALL_PLACES,
} from "~/lib/stripe-app/install";

// A POST that answers with a redirect is a form navigation, and Chromium checks every hop of it against the page's
// form-action. A target outside it is canceled (net::ERR_ABORTED) and the person stays on the page with no message:
// /stripe-app/authorize did exactly that live until form-action named dashboard.stripe.com (#1085). Reading the header
// cannot show this; only a browser does. So each page that posts and is redirected off-site is played here in a real
// Chromium: a page carrying the Content-Security-Policy withSecurityHeaders gives that path, a native POST form, and a
// 302 to the address that page's own code builds. Stripe's side is answered inside the browser (CDP Fetch) and every
// other host resolves nowhere, so nothing leaves the machine.

/** A page that posts and is sent off-site: the file that renders its form, its path, and every address its action
 *  redirects to. */
interface FormCase {
  source: string;
  path: string;
  targets: string[];
}

/** The Marketplace install link, in the form STRIPE_APP_*_INSTALL_URL holds (stripe-app/README.md). */
const INSTALL =
  "https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_app&redirect_uri=https%3A%2F%2Ffoxhoundapp.com%2Fstripe-app%2Finstalled";
const INSTALL_ENV = {
  STRIPE_APP_INSTALL_URL: INSTALL,
  STRIPE_APP_TEST_INSTALL_URL: `${INSTALL}&mode=test`,
  STRIPE_APP_SANDBOX_INSTALL_URL: `${INSTALL}&mode=sandbox`,
} as Env;

/** Where a Checkout Session's url points (Stripe makes it; only its origin matters to form-action). */
const CHECKOUT = "https://checkout.stripe.com/c/pay/cs_test_a1b2c3";

const FORM_CASES = {
  // The approve page: a code or the refusal, sent to the redirect_uri it accepts (appOAuthReturn, live and test).
  "stripe-app authorize": {
    source: "app/routes/stripe-app/authorize.tsx",
    path: "/stripe-app/authorize?stripe_account=acct_1&mode=test&state=s",
    targets: [true, false].flatMap((live) => [
      `${appOAuthReturn(live)}?code=c1&state=s`,
      `${appOAuthReturn(live)}?error=access_denied&state=s`,
    ]),
  },
  // The held install's "Link and return to Stripe": the app's onboarding modal, live and test.
  "stripe-app installed": {
    source: "app/routes/stripe-app/installed.tsx",
    path: "/stripe-app/installed",
    targets: [appOnboardingUrl("acct_1", true), appOnboardingUrl("acct_1", false)],
  },
  // Connect Stripe, posted before hydration or with no script: the install link for each place.
  connect: {
    source: "app/routes/auth/connect.tsx",
    path: "/connect",
    targets: INSTALL_PLACES.map((place) => {
      const url = buildAppInstallUrl(INSTALL_ENV, "st", place);
      if (!url) throw new Error(`buildAppInstallUrl gave no install link for ${place}`);
      return url;
    }),
  },
  // The anonymous audit's consent: Stripe Connect OAuth.
  "audit connect": {
    source: "app/routes/audit/connect.tsx",
    path: "/audit/connect",
    targets: [
      buildAuditAuthorizeUrl(
        { STRIPE_CLIENT_ID: "ca_x", BETTER_AUTH_URL: "https://foxhoundapp.com" } as Env,
        "st",
      ),
    ],
  },
  // Billing setup: a Checkout Session.
  billing: { source: "app/routes/app/billing/index.tsx", path: "/billing", targets: [CHECKOUT] },
  // The customer page, which has its own policy (Stripe.js): a Checkout Session.
  "card update": {
    source: "app/routes/utility/card-update.tsx",
    path: "/p/tok_1",
    targets: [CHECKOUT],
  },
} satisfies Record<string, FormCase>;

/** Every native POST form in app/ (`<form method="post">`, or React Router's `<Form reloadDocument>`), by file: the
 *  case above that plays it in the browser, or the actions its native forms post to (all on this origin; "" is the
 *  page's own address) and why those never send the browser off-site. A new one fails the guard below until it is
 *  declared here. */
const NATIVE_POST_FORMS: Record<
  string,
  { offSite: keyof typeof FORM_CASES } | { sameOrigin: string; actions: string[] }
> = {
  "app/routes/stripe-app/authorize.tsx": { offSite: "stripe-app authorize" },
  "app/routes/stripe-app/installed.tsx": { offSite: "stripe-app installed" },
  "app/components/auth-card.tsx": {
    sameOrigin: "ConfirmForm: Better Auth redirects to this site, signed in or back with ?error=",
    actions: [""],
  },
  "app/routes/app/open.tsx": {
    sameOrigin:
      "posts to /api/account/switch, which comes back to /open and on to a safe local path",
    actions: [ACCOUNT_SWITCH_URL],
  },
  "app/components/admin-merchants-parts.tsx": {
    sameOrigin: "posts to /admin/view-as, which redirects to /console",
    actions: ["/admin/view-as"],
  },
};

/** The constants a native form's action names, by the identifier written in the tag. */
const ACTION_CONSTANTS: Record<string, string> = { ACCOUNT_SWITCH_URL };

const NONCE = "YWJjZGVmZ2hpamtsbW5vcA==";

/** The page under test: its path's real policy, and a form that posts back to that same address. */
let current: { csp: string; target: string } = { csp: "", target: "" };
let server: Server;
let origin: string;
let browser: Browser;

function policyFor(path: string): string {
  const secured = withSecurityHeaders(
    new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
    new Request(`https://foxhoundapp.com${path}`),
    NONCE,
  );
  return secured.headers.get("content-security-policy") ?? "";
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === "POST") {
      res.writeHead(302, { location: current.target });
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": current.csp,
    });
    res.end(
      '<!doctype html><html lang="en"><title>form</title><form method="post"><button>Go</button></form></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Every host but this one resolves nowhere: a request the interception below missed fails rather than leaving.
  browser = await chromium.launch({
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

/** Submits the form on `path` and reports where the navigation ended: "reached <url>" when Stripe's side was asked
 *  for, or "aborted <error>" when the browser canceled the navigation, on the POST or a hop of its redirect. */
async function submit(page: Page, path: string, target: string): Promise<string> {
  current = { csp: policyFor(path), target };
  // Playwright's page.route does not see the hop a redirect makes, so Stripe is answered through CDP Fetch, which does.
  const cdp = await page.context().newCDPSession(page);
  const outcome = new Promise<string>((resolve) => {
    cdp.on("Fetch.requestPaused", (event) => {
      // Only the navigation reaching Stripe ends the submit; any other request Stripe's side is asked for is answered
      // and passed over.
      if (event.resourceType === "Document") resolve(`reached ${event.request.url}`);
      void cdp.send("Fetch.fulfillRequest", {
        requestId: event.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "content-type", value: "text/html" }],
        body: Buffer.from("<!doctype html><title>Stripe</title>").toString("base64"),
      });
    });
    page.on("requestfailed", (request) => {
      if (request.isNavigationRequest()) resolve(`aborted ${request.failure()?.errorText ?? ""}`);
    });
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] });
  await page.goto(`${origin}${path}`);
  await page.click("button");
  return outcome;
}

describe("a native POST that a page's action redirects off-site, in Chromium under that page's real policy", () => {
  for (const [name, { path, targets }] of Object.entries(FORM_CASES)) {
    it(`${name} reaches every address its action sends the browser to`, async () => {
      for (const target of targets) {
        const page = await browser.newPage();
        try {
          const ended = await submit(page, path, target);
          expect(ended, `${path} -> ${target}`).toBe(`reached ${target}`);
          await page.waitForURL(target);
          expect(page.url()).toBe(target);
        } finally {
          await page.close();
        }
      }
    }, 30_000);
  }
});

/** Each opening `<form ...>` or `<Form ...>` tag in `text`, braces in attribute expressions skipped. */
function formTags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(/<(?:\w+\.)?[Ff]orm\b/g)) {
    let depth = 0;
    let end = match.index;
    for (; end < text.length; end++) {
      const ch = text[end];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
    }
    tags.push(text.slice(match.index, end + 1));
  }
  return tags;
}

/** A form tag that posts natively, whatever script runs: `<form>` with method post however it is written (a string or
 *  a string expression, any case), or React Router's `<Form reloadDocument>`. */
function isNativePost(tag: string): boolean {
  return tag.startsWith("<form")
    ? /\bmethod=(?:\{\s*)?["'`]post["'`]/i.test(tag)
    : /\breloadDocument\b/.test(tag);
}

/** Where a native form posts: "" for its own page, a string literal, or a constant from ACTION_CONSTANTS; anything else
 *  is returned as written, so the guard names it. */
function actionOf(tag: string): string {
  const attr = /\baction=(?:"([^"]*)"|'([^']*)'|(\{))/.exec(tag);
  if (!attr) return "";
  const [, double, single] = attr;
  if (double !== undefined) return double;
  if (single !== undefined) return single;
  // An expression: up to its matching brace.
  const open = attr.index + attr[0].length - 1;
  let depth = 0;
  let close = open;
  for (; close < tag.length; close++) {
    if (tag[close] === "{") depth++;
    else if (tag[close] === "}" && --depth === 0) break;
  }
  const expression = tag.slice(open, close + 1);
  const constant = /^\{\s*([A-Za-z_$][\w$]*)\s*\}$/.exec(expression)?.[1];
  return constant !== undefined ? (ACTION_CONSTANTS[constant] ?? expression) : expression;
}

/** The files under app/ with a form that posts natively, and the actions of those forms. JSX lives in .tsx and .jsx. */
function nativePostForms(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.[jt]sx$/.test(path)) {
        const native = formTags(readFileSync(path, "utf8")).filter(isNativePost);
        if (native.length > 0) found.set(path, native.map(actionOf));
      }
    }
  };
  walk("app");
  return found;
}

describe("the native POST forms in app/", () => {
  it("are each declared: played in the browser above, or same-origin with the reason", () => {
    const found = nativePostForms();
    expect([...found.keys()]).toContain("app/routes/stripe-app/authorize.tsx");
    // A new one: declare it in NATIVE_POST_FORMS, and if its action can redirect off-site, add its case to FORM_CASES.
    expect([...found.keys()].sort()).toEqual(Object.keys(NATIVE_POST_FORMS).sort());
    for (const [file, declared] of Object.entries(NATIVE_POST_FORMS)) {
      if ("offSite" in declared) {
        expect(FORM_CASES[declared.offSite].source).toBe(file);
        continue;
      }
      // Same-origin: the file's native forms post exactly where declared, and each of those is this site's own path.
      expect([...new Set(found.get(file))].sort(), file).toEqual([...declared.actions].sort());
      for (const action of declared.actions) expect(action, file).toMatch(/^(?:$|\/(?!\/))/);
      expect(declared.sameOrigin.length).toBeGreaterThan(10);
    }
  });

  it("reads method and action however a tag writes them", () => {
    expect(isNativePost('<form method={"post"}>')).toBe(true);
    expect(isNativePost("<form method='POST'>")).toBe(true);
    expect(isNativePost('<form method="get">')).toBe(false);
    expect(isNativePost('<Form method="post" reloadDocument>')).toBe(true);
    expect(isNativePost('<Form method="post">')).toBe(false);
    expect(actionOf('<form method="post">')).toBe("");
    expect(actionOf('<form method="post" action="/logout">')).toBe("/logout");
    expect(actionOf('<form method="post" action={ACCOUNT_SWITCH_URL}>')).toBe(ACCOUNT_SWITCH_URL);
    expect(actionOf('<form method="post" action={next}>')).toBe("{next}");
    expect(actionOf('<form method="post" action={`/auth/${id}`}>')).toBe("{`/auth/${id}`}");
  });

  it("finds a native POST form and passes over a scripted one", () => {
    const tags = formTags(
      '<form method="post" className="x"><Form method="post"><f.Form method="post" reloadDocument>' +
        "<form onSubmit={(e) => { e.preventDefault(); }}>",
    );
    expect(tags).toEqual([
      '<form method="post" className="x">',
      '<Form method="post">',
      '<f.Form method="post" reloadDocument>',
      "<form onSubmit={(e) => { e.preventDefault(); }}>",
    ]);
  });
});
