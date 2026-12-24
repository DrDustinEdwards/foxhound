import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authContext, type AuthContext } from "~/lib/auth/context";
import { resolveThemePreference } from "~/lib/theme";

// The app shell's pages ask for the theme from three loaders (root, layout, page). Under the shell
// the account is already resolved, so the theme must come from that membership with no session or
// database read, and one request must work it out once.

const harness = vi.hoisted(() => ({ sessionReads: 0 }));

vi.mock("~/lib/auth/session", () => ({
  getSession: async () => {
    harness.sessionReads += 1;
    return null;
  },
}));

const { resolveThemeForRequest } = await import("~/lib/theme.server");

const COOKIES = "better-auth.session_token=tok; fh_theme=dark";

function signedIn(overrides: Partial<AuthContext> = {}): RouterContextProvider {
  const context = new RouterContextProvider();
  context.set(authContext, {
    userId: "user_1",
    userName: "Ada Fenwick",
    email: "ada@example.test",
    membership: {
      memberId: "m_1",
      accountId: "acct_1",
      accountName: "Fenwick Tea",
      role: "owner",
      theme: "light",
    },
    memberships: [],
    activeAccountId: "acct_1",
    isAdmin: false,
    isDemo: false,
    demoSignedIn: false,
    ...overrides,
  });
  return context;
}

const request = (cookie = COOKIES) =>
  new Request("https://foxhoundapp.com/console", { headers: { Cookie: cookie } });

beforeEach(() => {
  harness.sessionReads = 0;
});

describe("resolveThemeForRequest under the app shell", () => {
  it("takes the stored theme from the resolved membership, with no session read", async () => {
    await expect(resolveThemeForRequest({} as Env, request(), signedIn())).resolves.toBe("light");
    expect(harness.sessionReads).toBe(0);
  });

  it("works the theme out once per request", async () => {
    const context = signedIn();
    const first = resolveThemeForRequest({} as Env, request(), context);
    expect(resolveThemeForRequest({} as Env, request(), context)).toBe(first);
  });

  it("takes the demo visitor's cookie choice over the demo business's theme, with no session read", async () => {
    await expect(
      resolveThemeForRequest({} as Env, request(), signedIn({ isDemo: true })),
    ).resolves.toBe("dark");
    expect(harness.sessionReads).toBe(0);
  });

  it("keeps the session path for a demo visitor with no cookie, and follows the system when nobody is signed in", async () => {
    await expect(
      resolveThemeForRequest(
        {} as Env,
        request("better-auth.session_token=tok"),
        signedIn({ isDemo: true }),
      ),
    ).resolves.toBeNull();
    expect(harness.sessionReads).toBe(1);
  });

  it("falls back to the device cookie when the account has no stored theme (view as merchant)", async () => {
    const context = signedIn({
      membership: {
        memberId: "m_1",
        accountId: "acct_1",
        accountName: "Fenwick Tea",
        role: "owner",
        theme: null,
      },
    });
    await expect(resolveThemeForRequest({} as Env, request(), context)).resolves.toBe("dark");
    expect(harness.sessionReads).toBe(0);
  });
});

describe("resolveThemePreference", () => {
  it("falls back to the cookie without an account theme, and ignores an empty one", () => {
    expect(resolveThemePreference({ accountTheme: null, cookieTheme: "light" })).toBe("light");
    expect(resolveThemePreference({ accountTheme: "", cookieTheme: "light" })).toBeNull();
  });

  it("answers null with no account and no cookie, so the page follows the system", () => {
    expect(resolveThemePreference({ accountTheme: null, cookieTheme: null })).toBeNull();
  });
});
