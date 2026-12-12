import { createAuthMiddleware } from "better-auth/api";

import { DEMO_SESSION_COOKIE } from "~/lib/demo/constants";

/**
 * Every sign-in and sign-up ends the read-only demo in that browser. A signed-in person who opens the demo on purpose
 * sees it until they exit, but a cookie from a visit before signing in would otherwise go on winning over the real
 * account on every app page (guards.ts resolvesToDemo) for up to its 8 hours.
 */
export const endDemoOnSignIn = {
  id: "foxhound-end-demo-on-sign-in",
  hooks: {
    after: [
      {
        matcher: () => true,
        handler: createAuthMiddleware(async (ctx) => {
          if (!ctx.context.newSession) return;
          ctx.setCookie(DEMO_SESSION_COOKIE, "", {
            path: "/",
            secure: true,
            httpOnly: true,
            sameSite: "lax",
            maxAge: 0,
          });
        }),
      },
    ],
  },
};
