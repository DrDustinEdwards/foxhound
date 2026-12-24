import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authContext, type AuthContext } from "~/lib/auth/context";
import { DEFAULT_THEME, resolveThemePreference } from "~/lib/theme";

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

const request = () =>
  new Request("https://foxhoundapp.com/console", { headers: { Cookie: COOKIES } });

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

  it("keeps the session path for the demo, so its demo business's theme never wins", async () => {
    await expect(
      resolveThemeForRequest({} as Env, request(), signedIn({ isDemo: true })),
    ).resolves.toBe("dark");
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
    expect(resolveThemePreference({ accountTheme: "", cookieTheme: "light" })).toBe(DEFAULT_THEME);
  });
});
