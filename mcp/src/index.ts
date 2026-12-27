import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { privateRobotsResponse } from "@drdustinedwards/site-helpers/robots";
import { adminMcpWorker } from "@dustinedwards/site-runtime/admin-mcp";
import { foxhoundMcp } from "@dustinedwards/site-runtime/sites";

import type { AdminMcpEnv } from "./env";
import { isFoxhoundAdmin } from "./guard";
import { SERVER, serveAdminMcp } from "./server";

// Both Durable Objects are site-runtime's; neither holds money or reaches Foxhound's data.
export { RateLimiter } from "@dustinedwards/site-runtime/rate-limit/durable-object";
export { ToolCallLog } from "@dustinedwards/site-runtime/audit-log";

// The Admin MCP Worker at admin-mcp.foxhoundapp.com, kept apart from the app (the one exception to the single-Worker rule) so the process an admin AI talks to holds no Stripe key, money binding or database.
// WHO IS AN ADMIN IS NEVER DECIDED HERE: `admit` asks the admin API's /me at sign-in and every request, so a person dropped from ADMIN_EMAIL loses this door at once.

export default adminMcpWorker<AdminMcpEnv>({
  name: "Foxhound Admin",
  server: SERVER,
  site: foxhoundMcp,
  // Matches what foxhoundapp.com sends (workers/app.ts securityContact).
  securityTxt: { contact: "support@foxhoundapp.com", expires: "2027-09-28T00:00:00Z" },
  about: `<p>It can read Foxhound. With changes allowed, it can also pause merchants, stage changes and send test emails to your own inbox.</p>
<p>It can never refund, adjust, cancel or disconnect anything. Resuming, releasing the brake, enabling a cron and billing exemption are only staged, for you to confirm in /admin/staged.</p>`,
  admit: (env, user) => isFoxhoundAdmin(env, user.email.toLowerCase()),
  // FOXHOUND must be bound (fail).
  api: { binding: "FOXHOUND", name: "foxhound" },
  OAuthProvider,
  serve: (request, env, _ctx, caller) => {
    if (caller.kind === "admin") {
      const { props, scopes, auth } = caller;
      const clientId = typeof props.clientId === "string" ? props.clientId : undefined;
      return serveAdminMcp(request, env, {
        actor: props.email,
        client:
          typeof props.client === "string" && props.client ? props.client : "an unnamed AI client",
        clientId,
        scopes,
        // The verified token, so the SDK can send a write's 403 step-up before the tool runs.
        authInfo: {
          token: auth.token,
          clientId: auth.clientId ?? clientId ?? "",
          scopes: [...scopes],
          expiresAt: auth.expiresAt,
          resource: new URL(auth.audience),
          extra: { props: { email: props.email } },
        },
      });
    }
    // The list-only test key: it never reaches the admin API (agent keys are off on this server).
    return serveAdminMcp(request, env, {
      actor: caller.principal,
      client: "the list-only test key",
      scopes: [],
      probe: true,
    });
  },
  // Disallow every crawler.
  routes: (request) =>
    new URL(request.url).pathname === "/robots.txt" ? privateRobotsResponse() : null,
});
