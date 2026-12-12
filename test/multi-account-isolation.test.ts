import type Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb, d1Over } from "./helpers/inmemory-db";
import {
  A,
  Answered,
  B,
  NOW,
  USER,
  call,
  callWithParams,
  contextFor as contextOver,
  evidenceBucket,
  seedAccount,
} from "./helpers/two-accounts";

// Every authenticated surface renders the ACTIVE account and nothing else.
//
// The method is a differential: each loader is rendered twice as the same account,
// once where a second account holds a full set of rows and once where it does not
// exist at all. Identical renders mean nothing anywhere in the loader's chain saw
// the second account, which a per-field assertion cannot show. The second account's
// rows are larger and more numerous, so a leak moves a number.

const harness = vi.hoisted(() => ({ db: null as unknown }));
const sessionHarness = vi.hoisted(() => ({ session: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/auth/session", () => ({ getSession: async () => sessionHarness.session }));
// Settings lists signed-in devices through Better Auth, which this harness has none of.
vi.mock("~/lib/auth/auth.server", () => ({
  getBetterAuth: async () => ({
    api: { getSession: async () => null, listSessions: async () => [] },
  }),
}));

const dashboard = await import("~/routes/app/dashboard");
const recoveryIndex = await import("~/routes/app/recovery/index");
const payments = await import("~/routes/app/recovery/payments/index");
const sequences = await import("~/routes/app/recovery/sequences");
const winback = await import("~/routes/app/recovery/winback");
const expiringCards = await import("~/routes/app/recovery/expiring-cards");
const disputesIndex = await import("~/routes/app/disputes/index");
const billing = await import("~/routes/app/billing/index");
const settingsHub = await import("~/routes/app/settings/hub");
const settingsTeam = await import("~/routes/app/settings/team");
const settingsApiKeys = await import("~/routes/app/settings/api-keys");
const settingsNotifications = await import("~/routes/app/settings/notifications");
const settingsBrandVoice = await import("~/routes/app/settings/brand-voice");
const settingsEmail = await import("~/routes/app/settings/email");
const settingsAccount = await import("~/routes/app/settings/account");
const settingsAudit = await import("~/routes/app/settings/audit");
const settingsStripe = await import("~/routes/app/settings/stripe");
const intelligenceIndex = await import("~/routes/app/intelligence/index");
const intelligenceCustomers = await import("~/routes/app/intelligence/customers");
const intelligenceChurn = await import("~/routes/app/intelligence/churn");
const intelligenceReports = await import("~/routes/app/intelligence/reports");
const intelligenceRecommendations = await import("~/routes/app/intelligence/recommendations");
const auditDashboard = await import("~/routes/app/audit/dashboard");
const paymentsExport = await import("~/routes/app/recovery/payments/export");
const settingsDisputes = await import("~/routes/app/settings/disputes");
const help = await import("~/routes/app/help");

let sqlite: Database.Database;

// Evidence files live in R2: the stand-in answers any stored key, so the database row is what
// decides whether a merchant is served a file.
const contextFor = (accountId: string, accountName: string) =>
  contextOver(sqlite, accountId, accountName, { EVIDENCE: evidenceBucket(() => sqlite) });

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterAll(() => {
  vi.useRealTimers();
});

/** Every authenticated surface with a loader, by the name it is reported under. */
const SURFACES: {
  name: string;
  run: (ctx: unknown, url: string) => Promise<unknown>;
  platformWide?: true;
}[] = [
  { name: "dashboard", run: (c) => call(dashboard.loader, c, "/dashboard") },
  { name: "recovery/index", run: (c) => call(recoveryIndex.loader, c, "/recovery") },
  { name: "recovery/payments", run: (c) => call(payments.loader, c, "/recovery/payments") },
  { name: "recovery/sequences", run: (c) => call(sequences.loader, c, "/recovery/sequences") },
  { name: "recovery/winback", run: (c) => call(winback.loader, c, "/recovery/winback") },
  {
    name: "recovery/expiring-cards",
    run: (c) => call(expiringCards.loader, c, "/recovery/expiring-cards"),
  },
  { name: "disputes/index", run: (c) => call(disputesIndex.loader, c, "/disputes") },
  { name: "billing/index", run: (c) => call(billing.loader, c, "/billing") },
  { name: "settings/hub", run: (c) => call(settingsHub.loader, c, "/settings") },
  { name: "settings/team", run: (c) => call(settingsTeam.loader, c, "/settings/team") },
  { name: "settings/api-keys", run: (c) => call(settingsApiKeys.loader, c, "/settings/api-keys") },
  {
    name: "settings/notifications",
    run: (c) => call(settingsNotifications.loader, c, "/settings/notifications"),
  },
  {
    name: "settings/brand-voice",
    run: (c) => call(settingsBrandVoice.loader, c, "/settings/brand-voice"),
  },
  { name: "settings/email", run: (c) => call(settingsEmail.loader, c, "/settings/email") },
  { name: "settings/account", run: (c) => call(settingsAccount.loader, c, "/settings/account") },
  { name: "settings/audit", run: (c) => call(settingsAudit.loader, c, "/settings/audit") },
  { name: "settings/stripe", run: (c) => call(settingsStripe.loader, c, "/settings/stripe") },
  { name: "intelligence/index", run: (c) => call(intelligenceIndex.loader, c, "/intelligence") },
  {
    name: "intelligence/customers",
    run: (c) => call(intelligenceCustomers.loader, c, "/intelligence/customers"),
  },
  {
    name: "intelligence/churn",
    run: (c) => call(intelligenceChurn.loader, c, "/intelligence/churn"),
  },
  {
    name: "intelligence/reports",
    run: (c) => call(intelligenceReports.loader, c, "/intelligence/reports"),
  },
  {
    name: "intelligence/recommendations",
    run: (c) => call(intelligenceRecommendations.loader, c, "/intelligence/recommendations"),
  },
  { name: "audit", run: (c) => call(auditDashboard.loader, c, "/audit") },
  {
    name: "recovery/payments/export",
    run: (c) => call(paymentsExport.loader, c, "/recovery/payments/export"),
  },
  {
    name: "settings/disputes",
    run: (c) => call(settingsDisputes.loader, c, "/settings/disputes"),
  },
  // Platform-wide by design (cron health and the tool count): the differential still proves no
  // merchant's rows reach it, and the switch test below expects it NOT to move.
  { name: "help", run: (c) => call(help.loader, c, "/help"), platformWide: true },
];

const detailRoutes = {
  payment: await import("~/routes/app/recovery/payments/detail"),
  dispute: await import("~/routes/app/disputes/detail"),
  invoice: await import("~/routes/app/billing/invoice"),
  customer: await import("~/routes/app/intelligence/customer"),
  auditRun: await import("~/routes/app/audit/run"),
  evidenceFile: await import("~/routes/app/disputes/file"),
  welcome: await import("~/routes/app/welcome"),
  open: await import("~/routes/app/open"),
};

/** The id-bearing routes, keyed on the ACTING account's own row.
 *  `px` is that account's row-id prefix, which is how each surface asks for its
 *  own data rather than a hardcoded id that would only exist for one of them. */
const DETAIL_SURFACES: {
  name: string;
  run: (ctx: unknown, px: string) => Promise<unknown>;
  /** What a foreign id gets: 404, except where the route sends the merchant elsewhere. */
  refusedWith?: number;
}[] = [
  {
    name: "recovery/payments/:id",
    run: (c, px) => callWithParams(detailRoutes.payment.loader, c, { id: `fp_${px}_1` }),
  },
  {
    name: "disputes/:id",
    run: (c, px) => callWithParams(detailRoutes.dispute.loader, c, { id: `dsp_${px}_1` }),
  },
  {
    name: "billing/invoices/:id",
    run: (c, px) => callWithParams(detailRoutes.invoice.loader, c, { id: `inv_${px}_1` }),
  },
  {
    name: "intelligence/customers/:id",
    run: (c, px) => callWithParams(detailRoutes.customer.loader, c, { id: `cus_${px}_1` }),
  },
  {
    name: "audit/results/:id",
    run: (c, px) => callWithParams(detailRoutes.auditRun.loader, c, { id: `aud_${px}_1` }),
  },
  {
    name: "disputes/:id/files/:fileId",
    run: (c, px) =>
      callWithParams(detailRoutes.evidenceFile.loader, c, {
        id: `dsp_${px}_1`,
        fileId: `evf_${px}_1`,
      }),
  },
  {
    // A foreign connection sends the merchant back to the console rather than a 404.
    name: "welcome?connection",
    run: (c, px) =>
      callWithParams(detailRoutes.welcome.loader, c, {}, `/welcome?connection=conn_${px}`),
    refusedWith: 302,
  },
];

/** Render every surface as `accountId`. `withOther` decides whether the OTHER
 *  account exists in the database AT ALL, which is the whole experiment: if a
 *  loader's output moves when a stranger's rows appear, some query in its chain
 *  is unscoped. */
async function renderAll(accountId: string, withOther: boolean): Promise<Record<string, string>> {
  const fresh = createInMemoryDb();
  sqlite = fresh.sqlite;
  harness.db = fresh.db;

  // The acting account is always seeded identically. The other one is bigger and
  // has more rows, so a leak moves a number rather than coinciding with one.
  if (accountId === A) {
    seedAccount(sqlite, A, "Alpha Ltd", 1, 2);
    if (withOther) seedAccount(sqlite, B, "Beta Ltd", 7, 3);
  } else {
    seedAccount(sqlite, B, "Beta Ltd", 7, 3);
    if (withOther) seedAccount(sqlite, A, "Alpha Ltd", 1, 2);
  }

  const out: Record<string, string> = {};
  const ctx = contextFor(accountId, accountId === A ? "Alpha Ltd" : "Beta Ltd");
  for (const surface of SURFACES) {
    out[surface.name] = JSON.stringify(await surface.run(ctx, ""));
  }
  const px = accountId.slice(5, 9);
  for (const surface of DETAIL_SURFACES) {
    out[surface.name] = JSON.stringify(await surface.run(ctx, px));
  }
  return out;
}

const ALL_SURFACE_NAMES = [...SURFACES, ...DETAIL_SURFACES].map((s) => s.name);
const PER_ACCOUNT_SURFACE_NAMES = [
  ...SURFACES.filter((s) => !s.platformWide),
  ...DETAIL_SURFACES,
].map((s) => s.name);

describe("every surface renders the active account and nothing else", () => {
  const cases = [
    { actor: A, label: "Alpha" },
    { actor: B, label: "Beta" },
  ];

  for (const { actor, label } of cases) {
    it(`renders identically for ${label} whether or not the other account exists`, async () => {
      const withOther = await renderAll(actor, true);
      const alone = await renderAll(actor, false);

      const blended = ALL_SURFACE_NAMES.filter((n) => withOther[n] !== alone[n]);
      expect(blended).toEqual([]);
    });
  }
});

// The switch end to end: the real switch action, then the context rebuilt the way
// appShellMiddleware does, so which account is active is decided by the code.

const { action: switchAction } = await import("~/routes/api/account-switch");
const { listMemberships, resolveActiveMembershipFrom } = await import("~/lib/auth/account");
const { resolveThemeForRequest } = await import("~/lib/theme.server");

const SESSION_ID = "sess_switch";

describe("switching accounts moves every surface", () => {
  it("renders A, switches, and every surface then renders B", async () => {
    const fresh = createInMemoryDb();
    sqlite = fresh.sqlite;
    harness.db = fresh.db;
    sqlite
      .prepare(
        "INSERT INTO user (id, name, email, email_verified, updated_at) VALUES (?, ?, ?, 0, 0)",
      )
      .run(USER, USER, "owner@alpha.test");
    seedAccount(sqlite, A, "Alpha Ltd", 1, 2);
    seedAccount(sqlite, B, "Beta Ltd", 7, 3);
    sqlite
      .prepare(
        "INSERT INTO session (id, expires_at, token, updated_at, user_id, active_account_id) VALUES (?, ?, ?, 0, ?, NULL)",
      )
      .run(SESSION_ID, 9_999_999_999_999, "tok_switch", USER);
    sessionHarness.session = sessionFor(null);

    // Marker null: the fallback is the earliest membership, which is Alpha.
    const before = await renderFromSession();
    expect(before.accountId).toBe(A);
    await expect(resolveThemeForRequest({} as Env, signedInRequest())).resolves.toBe("dark");

    const response = await switchAction({
      request: switchRequest(B),
      context: contextFor(A, "Alpha Ltd"),
      params: {},
    } as never);
    expect((response as Response).status).toBe(302);
    sessionHarness.session = sessionFor(markerOf());

    const after = await renderFromSession();
    expect(after.accountId).toBe(B);

    // Every per-account surface moved: none still matches what Alpha saw.
    const unchanged = PER_ACCOUNT_SURFACE_NAMES.filter((n) => before.render[n] === after.render[n]);
    expect(unchanged).toEqual([]);

    await expect(resolveThemeForRequest({} as Env, signedInRequest())).resolves.toBe("light");
  });
});

function markerOf(): string | null {
  const row = sqlite
    .prepare("SELECT active_account_id AS m FROM session WHERE id = ?")
    .get(SESSION_ID) as { m: string | null } | undefined;
  return row?.m ?? null;
}

function sessionFor(activeAccountId: string | null): unknown {
  return {
    user: { id: USER, name: USER, email: "owner@alpha.test" },
    session: { id: SESSION_ID, activeAccountId },
  };
}

function signedInRequest(): Request {
  const headers = new Headers();
  headers.set("Cookie", "better-auth.session_token=tok_switch");
  return new Request("https://foxhoundapp.test/dashboard", { headers });
}

function switchRequest(accountId: string): Request {
  const form = new FormData();
  form.append("accountId", accountId);
  return new Request("https://foxhoundapp.test/api/account/switch", {
    method: "POST",
    body: form,
    headers: { referer: "https://foxhoundapp.test/dashboard" },
  });
}

/** Rebuild the context the way appShellMiddleware does, then render everything. */
async function renderFromSession(): Promise<{ accountId: string; render: Record<string, string> }> {
  const db = harness.db as Parameters<typeof listMemberships>[0];
  const memberships = await listMemberships(db, USER);
  const membership = resolveActiveMembershipFrom(memberships, markerOf());
  if (!membership) throw new Error("no membership resolved");
  const ctx = contextFor(membership.accountId, membership.accountName ?? "");
  const render: Record<string, string> = {};
  for (const surface of SURFACES) {
    render[surface.name] = JSON.stringify(await surface.run(ctx, ""));
  }
  const px = membership.accountId.slice(5, 9);
  for (const surface of DETAIL_SURFACES) {
    render[surface.name] = JSON.stringify(await surface.run(ctx, px));
  }
  return { accountId: membership.accountId, render };
}

describe("the evidence file route serves the merchant's own stored file", () => {
  it("answers Alpha's own file, by Alpha's key", async () => {
    // The bucket holds only stored keys, so this fails if the route built the key itself.
    await renderAll(A, true);
    const served = await detailRoutes.evidenceFile.loader({
      context: contextFor(A, "Alpha Ltd"),
      request: new Request("https://foxhoundapp.test/detail"),
      params: { id: "dsp_alph_1", fileId: "evf_alph_1" },
    } as never);
    expect((served as Response).status).toBe(200);
    expect(await (served as Response).text()).toBe(
      "file evidence/acct_alpha/dsp_alph_1/receipt-alph-1.pdf",
    );
  });
});

describe("/open, a link into one of the person's accounts", () => {
  const open = (account: string) =>
    callWithParams(
      detailRoutes.open.loader,
      contextFor(A, "Alpha Ltd"),
      {},
      `/open?account=${account}&to=/disputes/dsp_1`,
    );

  it("offers the switch to another account the person belongs to, by that account's name", async () => {
    expect(await open(B)).toEqual({
      kind: "switch",
      accountId: B,
      accountName: "Beta Ltd",
      activeName: "Alpha Ltd",
    });
  });

  it("is a 404 for an account the person does not belong to, saying who is signed in and nothing of the account", async () => {
    const refused = (await open("acct_gamma")) as { data: unknown; init: { status: number } };
    expect(refused.init.status).toBe(404);
    expect(refused.data).toEqual({ kind: "elsewhere", email: expect.any(String) });
  });
});

describe("the id-bearing routes refuse the other account's ids", () => {
  it("404s on every detail route when the id belongs to the other account", async () => {
    // The differential proves a detail route does not blend; this proves it does
    // not serve: an id is caller-supplied, so a route that scoped its summary
    // query and not its detail query would still hand one merchant another's invoice.
    await renderAll(A, true);
    const ctx = contextFor(A, "Alpha Ltd");
    const beta = B.slice(5, 9);

    for (const surface of DETAIL_SURFACES) {
      let status: number | string = "resolved";
      try {
        const result = await surface.run(ctx, beta);
        // intelligence/customer returns a value rather than throwing when it is
        // not entitled, so a resolved value is only acceptable if it carries no
        // detail at all.
        // A route that answers its refusal with a Response (rather than throwing it) is read by
        // that Response's status; ordinary data that happens to carry a status field is not.
        status = result instanceof Answered ? result.status : JSON.stringify(result);
      } catch (thrown) {
        status = thrown instanceof Response ? thrown.status : "threw";
      }
      expect(status, `${surface.name} served a foreign id`).toBe(surface.refusedWith ?? 404);
    }
  });
});

describe("the app shell, the one surface that must see other accounts", () => {
  it("keeps everything per-account EXCEPT the switcher list, which is the point of it", async () => {
    // The rule is inverted for the switcher list, which must change when a second
    // account exists; everything else the shell loads must not.
    const appShell = await import("~/layouts/app-shell");

    const render = async (withOther: boolean) => {
      const fresh = createInMemoryDb();
      sqlite = fresh.sqlite;
      harness.db = fresh.db;
      seedAccount(sqlite, A, "Alpha Ltd", 1, 2);
      if (withOther) seedAccount(sqlite, B, "Beta Ltd", 7, 3);
      sessionHarness.session = null;
      const memberships = withOther
        ? [
            { memberId: "m_a", accountId: A, accountName: "Alpha Ltd", role: "owner" },
            { memberId: "m_b", accountId: B, accountName: "Beta Ltd", role: "owner" },
          ]
        : [{ memberId: "m_a", accountId: A, accountName: "Alpha Ltd", role: "owner" }];
      const ctx = {
        get(key: unknown) {
          if (key === cloudflareContext) {
            return {
              env: { DB: d1Over(sqlite) } as unknown as Env,
              ctx: { waitUntil() {} } as unknown as ExecutionContext,
            };
          }
          return {
            userId: USER,
            userName: USER,
            email: "owner@alpha.test",
            membership: memberships[0],
            memberships,
            activeAccountId: A,
            isAdmin: false,
            isDemo: false,
            demoSignedIn: false,
          };
        },
      };
      return (await call(appShell.loader, ctx, "/dashboard")) as Record<string, unknown>;
    };

    const withB = await render(true);
    const alone = await render(false);

    expect((withB.accounts as unknown[]).length).toBe(2);
    expect((alone.accounts as unknown[]).length).toBe(1);

    // readAt is when the loader ran, for the page bar's "Updated ..." line: a
    // clock reading, not account data, so it differs between any two calls.
    const strip = (r: Record<string, unknown>) =>
      JSON.stringify(
        Object.fromEntries(Object.entries(r).filter(([k]) => k !== "accounts" && k !== "readAt")),
      );
    expect(strip(withB)).toBe(strip(alone));
  });
});
