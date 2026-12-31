// aislop-ignore-next-line ai-slop/hallucinated-import -- a Workers built-in, not an npm package
import { WorkerEntrypoint } from "cloudflare:workers";
import { siteApiStep } from "@dustinedwards/site-api";
import { d1SiteApiStore, tombstoned } from "@dustinedwards/site-api/store";
import { generateNonce } from "@dustinedwards/site-runtime/csp";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import {
  defineSite,
  siteRenderer,
  siteWorker,
  type GatewayStep,
} from "@dustinedwards/site-runtime/worker";
import type { ServerBuild } from "react-router";

import { markdownCopies } from "@drdustinedwards/site-helpers/markdown-copy";
import { setPageRenderer } from "@drdustinedwards/site-helpers/lastmod";
import { getDb } from "~/db";
import { purgeRenderMemo } from "~/lib/blog/render-memo-purge.server";
import { draftPostContext } from "~/lib/preview-context";
import { siteFiles } from "~/lib/seo/files";
import { SITE_ORIGIN } from "~/lib/seo/jsonld";
import { SUPPORT_EMAIL } from "~/lib/constants";
import { codePagePaths } from "~/routes/files/sitemap";
import { runScheduledJobs } from "~/lib/cron/run";
import { ensureCronTickerArmed } from "~/lib/cron/ticker";
import { TOKEN_ROUTES } from "~/lib/errors/token-routes";
import { withSecurityHeaders } from "~/lib/http/content-security-policy";
import { SPECULATION_OPTIONS } from "~/lib/http/speculation-rules";
import { limitPublicActions } from "~/lib/http/rate-limit";
import { handleMcpRequest } from "~/lib/mcp/handler.server";
import { handleQueueBatch } from "~/lib/queue/consumer";
import { FONT_PRELOADS } from "~/lib/preloads";
import { THEME_COOKIE } from "~/lib/theme";
import { integrationVia, VIA_COOKIE } from "~/lib/signup-source";

// Durable Objects cloudflare.config.ts binds.
export { MoneyWriteDurableObject } from "./money-writer";
export { CronLockDurableObject } from "./cron-lock";
// Runs the "*/5" jobs from an alarm (~/lib/cron/ticker.ts).
export { CronTickerDurableObject } from "./cron-ticker";
// Bound as AUTH_RATE_LIMITER.
import { RateLimiter } from "@dustinedwards/site-runtime/rate-limit/durable-object";
export { RateLimiter };
// RATE_LIMITER uses the same class under its old name: retiring the name would delete a Durable Object namespace.
export class RateLimiterDurableObject extends RateLimiter {}
export { ToolCallLog } from "@dustinedwards/site-runtime/audit-log";
// Served only to a service binding that names this entrypoint.
export { AdminApi } from "./admin-api";

const serverBuild = () => import("virtual:react-router/server-build") as Promise<ServerBuild>;

/** Carrel's site API and preview links. The path is checked before the import. A preview writes nothing and its headers must not be overwritten (the token is the address); any Carrel write can change a stored page, so pages are purged. */
const carrel = siteApiStep<Env>(async (env, kit) => {
  const { carrelSiteApi } = await import("~/lib/carrel/handler.server");
  // A preview renders the draft through the post's own route in-process, never stored.
  return carrelSiteApi(env, (request, draft) =>
    kit.render(request, { set: (context) => context.set(draftPostContext, draft) }),
  );
});

/** Capsid Admin's backups and run-a-job, behind its own bearer. A step, not the shared `operator` option, so the cron registry stays off page renders. */
const operator: GatewayStep<Env> = async (request, env, _ctx, kit) => {
  if (kit.url.pathname !== "/api/operator") return undefined;
  const { operatorReply } = await import("~/lib/operator.server");
  return operatorReply(request, env);
};

/** The Stripe App's backend, answered with open CORS because the extension's iframe has a null origin. */
const stripeApp: GatewayStep<Env> = async (request, env, ctx, kit) => {
  if (!kit.url.pathname.startsWith("/api/stripe-app/")) return undefined;
  const { stripeAppReply } = await import("~/lib/stripe-app/api.server");
  return stripeAppReply(request, env, kit.url.pathname, (work) => ctx.waitUntil(work));
};

/** /api/v1, for Zapier and a merchant's own code, behind an integration key. */
const integrationApi: GatewayStep<Env> = async (request, env, _ctx, kit) => {
  if (!kit.url.pathname.startsWith("/api/v1/")) return undefined;
  const { integrationApiReply } = await import("~/lib/integrations/api.server");
  return integrationApiReply(request, env, kit.url);
};

/** What a connected tool sends us itself: a Slack command, an Intercom inbox card. Each is proved by the tool's signature. */
const toolCalls: GatewayStep<Env> = async (request, env, _ctx, kit) => {
  if (!kit.url.pathname.startsWith("/api/tools/")) return undefined;
  const { toolReply } = await import("~/lib/integrations/calls.server");
  return toolReply(request, env, kit.url.pathname);
};

/** The merchant MCP endpoint. The path is checked before the import, keeping the tool graph off marketing requests; the cache policy classes /mcp private (no-store). */
const mcp: GatewayStep<Env> = async (request, env, _ctx, kit) => {
  if (kit.url.pathname !== "/mcp") return undefined;
  const { MERCHANT_TOOLS } = await import("~/lib/mcp/tools.server");
  return handleMcpRequest(request, env, MERCHANT_TOOLS);
};

// Only the sitemap's pages get a Markdown copy. llmsFull: false keeps the site's own /llms-full.txt, which leaves pricing numbers to /pricing.
// siteMarkdown: false makes a copy without first requesting the .md path, which the 404 counter would count.
const CODE_PAGES = new Set(codePagePaths());

/** The site's Worker (site-runtime ./worker). Cache rule (test/cache-policy.test.ts): a public route's `headers` is publicPageHeaders (stored, Vary: Cookie); every other answer leaves private, no-store. */
const site = defineSite<Env>({
  name: "Foxhound",
  serverBuild,
  mode: import.meta.env.MODE,
  withSecurityHeaders,
  // no-transform keeps each page's ETag; public pages write the Web Analytics beacon themselves (app/root.tsx).
  untransformedPages: true,
  // Foxhound lists its own security contact, not the network's.
  securityContact: SUPPORT_EMAIL,
  // https, bare host, no trailing slash.
  canonical: { host: "foxhoundapp.com" },
  files: siteFiles,
  speculationExclude: SPECULATION_OPTIONS.exclude,
  // limitPublicActions runs first. Sign-in, signup, reset and Better Auth's endpoints are limited inside their actions, where a ".data" spelling of the path cannot slip past.
  steps: [limitPublicActions, carrel, operator, mcp, stripeApp, integrationApi, toolCalls],
  // Cross-site writes are refused, except Better Auth's endpoints and the Stripe App's backend, whose null-origin calls carry no cookie and are proved by Stripe's signature.
  crossSiteExempt: ["/api/auth/", "/api/stripe-app/"],
  publicCookies: [THEME_COOKIE, VIA_COOKIE],
  preloads: [...FONT_PRELOADS],
  onNotFound: (response, request, env) =>
    tombstoned(response, new URL(request.url).pathname, d1SiteApiStore(env.DB)),
  wrap: (handler) => {
    const copies = markdownCopies(handler, {
      origin: SITE_ORIGIN,
      llmsFull: false,
      siteMarkdown: false,
      skip: (path) => !(CODE_PAGES.has(path) || path.startsWith("/blog/")),
    });
    // A link from an integration or a listing (?via=) is remembered for the signup it may become.
    return async (request, env, ctx) =>
      integrationVia.remember(request, await copies(request, env, ctx));
  },
  // Idle admins are signed out of Access after an hour.
  adminIdle: [{ secret: (env) => env.ADMIN_IDLE_SECRET }],
  // Each carries one person's token.
  tokenRoutes: TOKEN_ROUTES,
});

// The daily page-dates job reads each code-written sitemap page as rendered.
setPageRenderer(async (path, env) => {
  const noContext = {
    waitUntil() {},
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  const response = await site.render(
    new Request(`https://foxhoundapp.com${path}`),
    env,
    noContext,
    {
      nonce: generateNonce(),
    },
  );
  const html = (response.headers.get("content-type") ?? "").includes("text/html");
  return response.ok && html ? response.text() : null;
});

/** The cacheable entrypoint. The gateway sends it only anonymous reads; it stores public answers with their nonce, which the gateway renews per reader. */
export class Renderer extends siteRenderer(WorkerEntrypoint<Env>, site) {
  /** Every page purge also drops stored renders, so a render is never fresher than a page. A generation that cannot be raised is tried twice, logged, and the purge answers false. */
  override async purgePages(why: string, tags?: string[]): Promise<boolean | null> {
    let raised = false;
    for (let attempt = 0; attempt < 2 && !raised; attempt++) {
      try {
        await purgeRenderMemo(getDb(this.env), Date.now());
        raised = true;
      } catch (error) {
        if (attempt === 1)
          logEvent(
            "render-memo-purge-failed",
            { why, error: errorMessage(error) },
            { level: "error" },
          );
      }
    }
    const purged = await super.purgePages(why, tags);
    return raised ? purged : false;
  }
}

// Under Sentry (site-runtime ./sentry).
export default siteWorker(site, {
  // Every registered queue. Mail is sent directly by jobs, not through a queue.
  async queue(batch, env, ctx) {
    // Arms the ticker soon after a deploy rather than at the next 03:00 UTC run. Never throws, so not awaited.
    ctx.waitUntil(ensureCronTickerArmed(env));
    await handleQueueBatch(batch, env);
  },
  // Not the shared `cron`: each job runs behind Foxhound's gates (app/lib/cron/run.ts). Sequential, to bound D1 load.
  async scheduled(controller, env) {
    // Every trigger re-arms the ticker, so the daily run does even if "*/5" is not firing.
    await ensureCronTickerArmed(env);
    // Dynamic, to keep the cron registry's import graph off fetch() and queue().
    const { jobsForSchedule } = await import("~/lib/cron/registry");
    // NO TRY/CATCH, deliberately: site-runtime's runJobs isolates each job, and runScheduledJobs throws after the last one so Cloudflare marks the invocation failed.
    await runScheduledJobs(env, jobsForSchedule(controller.cron));
  },
}) satisfies ExportedHandler<Env>;
