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
import { SITE_ORIGIN, SUPPORT_EMAIL } from "~/lib/seo/jsonld";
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

// Durable Objects exported from the worker entry so cloudflare.config.ts can bind them.
export { MoneyWriteDurableObject } from "./money-writer";
export { CronLockDurableObject } from "./cron-lock";
// The five-minute ticker: runs the "*/5 * * * *" jobs from an alarm, so they
// keep running when Cloudflare stops firing that trigger (~/lib/cron/ticker.ts).
export { CronTickerDurableObject } from "./cron-ticker";
// site-runtime's limiter class, bound as AUTH_RATE_LIMITER: the sign-in and
// signup limiter (app/lib/auth/rate-limit.server.ts).
import { RateLimiter } from "@dustinedwards/site-runtime/rate-limit/durable-object";
export { RateLimiter };
// RATE_LIMITER (app/lib/http/rate-limit.ts) counts with the same class under its old name, which keeps its namespace: retiring the name would delete a Durable Object namespace.
export class RateLimiterDurableObject extends RateLimiter {}
// The merchant MCP's append-only tool-call log, bound as TOOL_CALL_LOG
// (app/lib/mcp/call-log.server.ts).
export { ToolCallLog } from "@dustinedwards/site-runtime/audit-log";
// The admin API, served only to a service binding that names this entrypoint;
// the public fetch below does not route it.
export { AdminApi } from "./admin-api";

const serverBuild = () => import("virtual:react-router/server-build") as Promise<ServerBuild>;

/**
 * The public request bucket, before anything else of Foxhound's runs. Sign-in, signup, reset and Better Auth's own
 * endpoints are limited inside their actions by site-runtime's limiter, where a ".data" spelling of the path cannot
 * slip past it.
 */
const rateLimit: GatewayStep<Env> = (request, env) => limitPublicActions(request, env);

/** CARREL'S SITE API with its preview links (/preview/<token>, site-api's PREVIEW_LINK_PATH). Inside /api/carrel/v1 the package enforces rate limit, key and route in that order. The path is checked before the import so the adapter graph stays off every page render. A preview link is noindex, private, no-store and no-referrer from the package (the set does not overwrite them, so the token, which is the address, is never sent on) and writes nothing; any write Carrel makes (a post, its schedule, a media library picture a post shows) can change a stored page, so the pages are purged. */
const carrel = siteApiStep<Env>(async (env, kit) => {
  const { carrelSiteApi } = await import("~/lib/carrel/handler.server");
  // A preview renders the draft through the post's own route in-process (kit.render), never stored.
  return carrelSiteApi(env, (request, draft) =>
    kit.render(request, { set: (context) => context.set(draftPostContext, draft) }),
  );
});

/**
 * THE OPERATOR API (app/lib/operator.server.ts): Capsid Admin's backups and run a job now, behind its own bearer. A
 * step rather than the shared `operator` option, so the cron registry is imported only on its path, never on a page
 * render.
 */
const operator: GatewayStep<Env> = async (request, env, _ctx, kit) => {
  if (kit.url.pathname !== "/api/operator") return undefined;
  const { operatorReply } = await import("~/lib/operator.server");
  return operatorReply(request, env);
};

/** THE STRIPE APP'S BACKEND (app/lib/stripe-app/api.server.ts): the Dashboard extension's signed calls, answered with
 * open CORS because the extension's iframe has a null origin. The path is checked before the import. */
const stripeApp: GatewayStep<Env> = async (request, env, ctx, kit) => {
  if (!kit.url.pathname.startsWith("/api/stripe-app/")) return undefined;
  const { stripeAppReply } = await import("~/lib/stripe-app/api.server");
  return stripeAppReply(request, env, kit.url.pathname, (work) => ctx.waitUntil(work));
};

/** THE MERCHANT MCP ENDPOINT: JSON-RPC over POST with its own header contract and bearer auth. The path is checked before the import, which keeps the tool modules' graph (the ORM, the billing and intelligence views) off every marketing request. The cache policy (respond) classes /mcp private, which is what pins it no-store. */
const mcp: GatewayStep<Env> = async (request, env, _ctx, kit) => {
  if (kit.url.pathname !== "/mcp") return undefined;
  const { MERCHANT_TOOLS } = await import("~/lib/mcp/tools.server");
  return handleMcpRequest(request, env, MERCHANT_TOOLS);
};

// Prelum's markdownCopies: each public page has a Markdown copy at its path plus .md and answers Accept: text/markdown.
// Only the sitemap's pages get one (the pages written in code, and the blog's posts, archive and tags); the signed-in
// app, the audit, the admin and the APIs do not. /llms-full.txt stays the site's own (llmsFull: false): it states the
// product lineup and leaves pricing numbers to /pricing, which a copy built from whole pages would not.
// siteMarkdown: false makes a copy without first asking the site for the .md path, which the 404 counter would count.
const CODE_PAGES = new Set(codePagePaths());

/**
 * The site's Worker (site-runtime ./worker). What is Foxhound's own: its machine files, its rate limit, Carrel's site API, the operator
 * API and the merchant MCP as steps; the theme in the cache key; Carrel's tombstones on a 404; the Markdown copies;
 * the admin idle sign-out; and the token routes cut from the logs. The cache rule is the network's (test/cache-policy.test.ts):
 * a public route's `headers` is publicPageHeaders (stored, Vary: Cookie), and every other answer leaves private, no-store.
 */
const site = defineSite<Env>({
  name: "Foxhound",
  serverBuild,
  mode: import.meta.env.MODE,
  withSecurityHeaders,
  // Every HTML page leaves with no-transform, so the edge edits none and each keeps its ETag; a public page writes the
  // Web Analytics beacon and the Search for Agents lines itself (app/root.tsx).
  untransformedPages: true,
  // Foxhound is not part of the Dustin Edwards network: security.txt lists its own contact, as the Security page does.
  securityContact: SUPPORT_EMAIL,
  // One hop to the canonical address: https, the bare host, no trailing slash.
  canonical: { host: "foxhoundapp.com" },
  // robots.txt, ai.txt, site.webmanifest and the IndexNow key file (Prelum's standardFiles, app/lib/seo/files.ts).
  files: siteFiles,
  speculationExclude: SPECULATION_OPTIONS.exclude,
  steps: [rateLimit, carrel, operator, mcp, stripeApp],
  // A cross-site write is refused before the steps, except here. Better Auth's own endpoints (the default), and the
  // Stripe App's backend: its calls come from the Dashboard extension's null-origin iframe, carry no cookie, and are
  // proved by Stripe's signature alone (app/lib/stripe-app/api.server.ts).
  crossSiteExempt: ["/api/auth/", "/api/stripe-app/"],
  publicCookies: [THEME_COOKIE],
  preloads: [...FONT_PRELOADS],
  onNotFound: (response, request, env) =>
    tombstoned(response, new URL(request.url).pathname, d1SiteApiStore(env.DB)),
  wrap: (handler) =>
    markdownCopies(handler, {
      origin: SITE_ORIGIN,
      llmsFull: false,
      siteMarkdown: false,
      skip: (path) => !(CODE_PAGES.has(path) || path.startsWith("/blog/")),
    }),
  // An admin idle for an hour is signed out of Access (site-runtime ./access).
  adminIdle: [{ secret: (env) => env.ADMIN_IDLE_SECRET }],
  // The unsubscribe, card update, engagement and invite links each carry one person's token.
  tokenRoutes: TOKEN_ROUTES,
});

// The daily page-dates job reads each code-written sitemap page as the Renderer would render it (app/lib/page-dates.server.ts).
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

/**
 * THE CACHEABLE ENTRYPOINT (site-runtime ./worker; cloudflare.config.ts `exports`). The gateway sends it only an anonymous
 * read; what a public route answers is stored by the Workers cache under the key the gateway names, with the nonce it
 * was rendered with, which the gateway renews for every reader. Anything else leaves with an edge no-store.
 */
export class Renderer extends siteRenderer(WorkerEntrypoint<Env>, site) {
  /**
   * Every purge of the stored pages also drops the stored renders (purgeRenderMemo raises their generation), so one is never
   * fresher than a page: the pages are purged after any accepted write, a schedule change or a media library change. A
   * generation that cannot be raised is tried twice, then logged as an error (Sentry reports it); the edge purge still runs
   * and the purge answers false.
   */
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

// Under Sentry (site-runtime ./sentry) with the shared fetch: the queue consumer and Foxhound's own cron.
export default siteWorker(site, {
  // Queue consumer for every queue cloudflare.config.ts registers: foxhound-audit and foxhound-email-events (bounces and complaints). Mail itself is sent directly by the job that sends it, not through a queue.
  async queue(batch, env, ctx) {
    // Arms the five-minute ticker if its alarm is not set (a no-op once it is). The queues run whenever mail is sent or an email event arrives, so this arms the ticker soon after a deploy rather than at the next 03:00 UTC daily run. Off the batch's path: it never throws and is not awaited.
    ctx.waitUntil(ensureCronTickerArmed(env));
    await handleQueueBatch(batch, env);
  },
  // Cron Triggers: Foxhound's own, not the shared `cron`, because each job runs behind Foxhound's gates (config + interval + DO lock, app/lib/cron/run.ts) and the five-minute ticker must be re-armed on every trigger. Jobs are independent, run sequentially to keep D1 load bounded.
  async scheduled(controller, env) {
    // Every trigger, on every schedule, makes sure the five-minute ticker's
    // alarm is set, so the daily 03:00 UTC run re-arms it even while the
    // "*/5 * * * *" trigger is not firing. Idempotent, and it never throws.
    await ensureCronTickerArmed(env);
    // Dynamic, not static: keeps the billing/Intelligence-AI/recovery-tick import graph (app/lib/cron/registry.ts) out of the fetch()/queue() code paths, which never call this.
    const { jobsForSchedule } = await import("~/lib/cron/registry");
    // NO TRY/CATCH HERE, AND THAT IS DELIBERATE. Per-job isolation lives in
    // site-runtime's runJobs: a throw, from a handler or its gates, is that
    // job's recorded failure and the next job still runs. runScheduledJobs
    // throws after the last job when any failed, so Cloudflare marks the
    // invocation failed.
    await runScheduledJobs(env, jobsForSchedule(controller.cron));
  },
}) satisfies ExportedHandler<Env>;
