/// <reference types="node" />
import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "foxhound",
    // No newer than the workerd that @cloudflare/vite-plugin bundles supports, or `npm run dev` refuses to start.
    compatibilityDate: "2026-12-22",
    // global_fetch_strictly_public: a fetch to a hostname on this zone goes out to the internet, never to the origin, and
    // @cloudflare/workers-oauth-provider refuses to fetch a client metadata document without it (app/lib/oauth/client-metadata.server.ts).
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    entrypoint: "./workers/app.ts",
    // Single environment: Worker "foxhound" at foxhoundapp.com, with workers.dev off so no second origin serves it. D1
    // "foxhound" is production: every remote command naming it is a production write, and devkit-db-migrate guards the
    // migration path.
    workersDev: false,
    domains: ["foxhoundapp.com", "www.foxhoundapp.com"],
    // The daily 03:00 run syncs every account's Intelligence in one invocation,
    // several Stripe calls per customer, with about fifteen other daily jobs.
    // The paid default of 10,000 subrequests per invocation runs out after a few
    // large merchants; Cloudflare allows up to 10 million (changelog 2026-02-11).
    limits: {
      subrequests: 1000000,
    },
    // D1 "foxhound" answers from Denver (DEN, WNAM). Without placement each
    // gateway query crossed from the reader's colo: 60+ ms from the US coasts,
    // 150+ from Europe. Azure West Central US (Wyoming) is the closest named
    // cloud region; Cloudflare runs the fetch handler in the colo nearest it
    // (developers.cloudflare.com/workers/configuration/placement).
    placement: {
      region: "azure:westcentralus",
    },
    // WORKERS CACHE (345 binding 4; the gateway and Renderer since site-runtime
    // 0.33.0's ./edge-cache). The default export has the cache DISABLED, so it
    // runs on every request, hits included; the Renderer entrypoint has it on,
    // and the gateway sends it only an anonymous GET of a public page or files
    // route (app/lib/http/cache-policy.ts, edgeCacheable), keyed by path, query
    // and theme. A request with a session cookie never reaches it.
    //
    // WHY THE FIRST TWO ENABLES WERE NOT ENOUGH, kept because the lesson is the
    // design: with the whole Worker cached, the Worker does not run on a hit, so
    // nothing computed inside it can govern what is SERVED. Session 53's enable
    // returned a stored anonymous `/` to a signed-in request and was reverted;
    // 348 re-enabled it behind `Vary: Cookie`, which keys the cache by cookie.
    // The gateway now makes that decision in code that runs on every request,
    // and Vary stays as the second lock (CLAUDE.md, Tenants).
    //
    // A stored page carries no CSP nonce (its inline scripts are trusted by
    // hash), sets no cookie, and is purged by its "pages" tag on every Carrel
    // write. The purge runs inside the Renderer,
    // because a purge reaches only its own entrypoint's cache.
    //
    // COST, accepted knowingly: with caching on, every request is billed at the
    // standard Workers request rate INCLUDING static asset requests, which are
    // normally free (developers.cloudflare.com/workers/cache/).
    //
    // cross_version_cache is left at its default of false, so the Worker version
    // is part of the cache key and every deploy resets the cache.
    cache: {
      enabled: true,
    },
    // Logs: every invocation (head_sampling_rate 1), stated so a change to it is a reviewed one. Traces: one in ten.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
    // All scheduled jobs are Cron Triggers (no HTTP cron surface, no
    // CRON_SECRET). scheduled() dispatches by controller.cron to the registered
    // jobs (app/lib/cron/registry.ts); each is gated by cron_config + a per-cron DO
    // lock and logs to cron_run_log. These schedules MUST match the
    // CRON_SCHEDULE_* constants (every 5 min recovery tick, 0 3 * * * daily
    // retention, 0 4 1 * * monthly billing, 0 9 * * * expiring-card alerts).
    // "0 8 * * MON" is the weekly merchant digest, written as MON because
    // Cloudflare numbers weekdays 1 = Sunday. Every schedule in the cron
    // registry MUST appear here or the job never fires, and a test guards it.
    // "0 9 * * *" is the expiring-card alert.
    // "* * * * *" is site-api-maintenance: failed hooks retry and old trash
    // empties. The five-minute ticker runs it too, in case this trigger stops
    // firing as "*/5" did (~/lib/cron/ticker.ts).
    triggers: [
      triggers.scheduled({ schedule: "*/5 * * * *" }),
      triggers.scheduled({ schedule: "0 3 * * *" }),
      triggers.scheduled({ schedule: "0 4 1 * *" }),
      triggers.scheduled({ schedule: "0 8 * * MON" }),
      triggers.scheduled({ schedule: "0 9 1 * *" }),
      triggers.scheduled({ schedule: "0 9 * * *" }),
      triggers.scheduled({ schedule: "* * * * *" }),
      // THE MONTHLY AUDIT QUEUE (job_97878f0d1fde). The monthly-audit cron sends
      // one message per opted-in account through AUDIT_QUEUE and this Worker's own
      // queue() handler audits one account per invocation, so a large account
      // spends its Stripe pages in its own subrequest budget and cannot starve the
      // accounts after it. maxBatchSize 1 is what makes it one account per
      // invocation; maxRetries mirrors AUDIT_QUEUE_MAX_RETRIES; maxConcurrency
      // keeps the Stripe and model calls from fanning out across every account at
      // once; retryDelay spreads the four deliveries over minutes, so a short
      // Stripe or model outage cannot use every attempt. No dead-letter queue: the audit_digest_runs row keeps the error and
      // the last attempt raises the monthly-audit failure alert.
      // The anonymous audit's delayed Stripe grant revoke rides this same queue,
      // sent with delaySeconds by /audit/callback (app/lib/audit/grant-revoke.server.ts).
      triggers.queue({
        name: "foxhound-audit",
        maxBatchSize: 1,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 60,
        maxConcurrency: 5,
      }),
      // THE BOUNCE AND COMPLAINT QUEUE (376 item (9), core.md blocker 6). The
      // queue was created on the account in the same session as this line
      // (`wrangler queues create foxhound-email-events`, id 4b5439fe...); it did
      // not exist before, so consumer.ts's second arm was unreachable twice
      // over: no registration and no queue.
      //
      // No dead-letter queue: an event that exhausts its retries is dropped.
      //
      // Its producer is the Email Sending event subscription on send.foxhoundapp.com
      // (message.bounced, message.complained), created 2026-12-04.
      triggers.queue({
        name: "foxhound-email-events",
        maxBatchSize: 10,
        maxBatchTimeout: 30,
        maxRetries: 3,
      }),
    ],
    env: {
      // Canonical origin for Better Auth callbacks/redirects and the Stripe Connect
      // redirect URI. Non-secret.
      BETTER_AUTH_URL: bindings.text("https://foxhoundapp.com"),
      // Turnstile site key (public, non-secret; safe to commit), widget
      // "Foxhound" on foxhoundapp.com. TURNSTILE_SECRET_KEY (env.d.ts, a Worker
      // secret) is the other half; the check runs only when both are set, and
      // until then auth.server.ts lets the link through ("off-until-keys").
      TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAAFsFHhwjNpVpV-tg"),
      // The deployed commit for /health's `sha`: the deploy job's build reads GITHUB_SHA. Empty for a local build.
      DEPLOY_SHA: bindings.text(process.env.GITHUB_SHA ?? ""),
      // The capture extension's Chrome Web Store id (extension/README.md). Empty until the store has it, and the dispute page then has no "Capture evidence".
      CAPTURE_EXTENSION_ID: bindings.text(process.env.CAPTURE_EXTENSION_ID ?? ""),
      DB: bindings.d1({
        name: "foxhound",
        id: "3ad240ed-de30-4684-a181-1da33ea08b65",
      }),
      // Nightly D1 dump bucket (job_f7f35d4b7ac7, bound under job_7bbec6ab48d1).
      // Bucket foxhound-backups was created on the account 2026-10-09. The d1-backup
      // cron job (app/lib/backup/d1-backup.ts) writes here and /health reads the
      // newest run from it; until this binding existed every nightly run threw.
      BACKUPS: bindings.r2({ name: "foxhound-backups" }),
      // Merchant dispute evidence files.
      EVIDENCE: bindings.r2({ name: "foxhound-dispute-evidence" }),
      // The blog's media library: the pictures Carrel uploads for posts, served
      // publicly at /media/<key> (app/routes/files/media.ts), plus the earlier
      // bytes of each one under revisions/, which that route never serves. A
      // bucket of its own because neither one above may hold public files: the
      // backups are full D1 dumps and the evidence is merchants' private files.
      // THE BUCKET MUST EXIST BEFORE THIS DEPLOYS (a merge to main deploys).
      MEDIA: bindings.r2({ name: "foxhound-media" }),
      // The merchant MCP's tool-call log copies (area 11, L6-L7): the daily
      // tool-call-log-export job copies new TOOL_CALL_LOG rows here as
      // tool-calls/<first>-<last>.json, then the log drops copied rows older
      // than 90 days. A lock rule on tool-calls/ keeps a copy from being
      // changed or removed. THE BUCKET MUST EXIST BEFORE THIS DEPLOYS.
      AUDIT_BUCKET: bindings.r2({ name: "foxhound-tool-calls" }),
      // Cloudflare Images, through site-runtime ./image only: the blog's responsive
      // sizes (a closed width set, so every billed transform is one the page links),
      // and the turns, mirrors and shrinks an editor asks for in Carrel.
      IMAGES: bindings.images({}),
      // Cloudflare Email Service send binding.
      // Three domains onboarded, Enabled + DNS Configured: foxhoundapp.com (apex),
      // send.foxhoundapp.com (EMAIL_SEND_DOMAIN, dunning), auth.foxhoundapp.com
      // (EMAIL_AUTH_DOMAIN, transactional auth). No destination address or
      // allowedDestinationAddresses: Foxhound sends dunning mail to arbitrary
      // merchant customers, so a destination allowlist would break the product.
      // allowedSenderAddresses IS set: every send this codebase issues
      // constructs its own `from` from one of exactly two fixed constants
      // (EMAIL_FROM_ADDRESS, EMAIL_AUTH_SENDER_ADDRESS), never a caller-supplied
      // address, so this closes off an entire class of misdirected sends (a bug,
      // or a future change that mistakenly threads an arbitrary address into
      // `from`) at the infrastructure level for zero operational cost today. Add
      // a third address here first if a third sender is ever introduced.
      EMAIL: bindings.sendEmail({
        allowedSenderAddresses: ["recovery@send.foxhoundapp.com", "noreply@auth.foxhoundapp.com"],
      }),
      AUDIT_QUEUE: bindings.queue({ name: "foxhound-audit" }),
      // Per-account money-write serializer.
      MONEY_WRITER: bindings.durableObject({
        worker: "foxhound",
        exportName: "MoneyWriteDurableObject",
      }),
      // Per-cron mutex, addressed by idFromName(cronName).
      CRON_LOCK: bindings.durableObject({
        worker: "foxhound",
        exportName: "CronLockDurableObject",
      }),
      // The five-minute ticker (app/lib/cron/ticker.ts): one instance whose
      // alarm runs the "*/5 * * * *" jobs every five minutes, because
      // Cloudflare stopped firing that trigger on 2026-10-23. Armed from
      // scheduled() and queue(), never from fetch().
      CRON_TICKER: bindings.durableObject({
        worker: "foxhound",
        exportName: "CronTickerDurableObject",
      }),
      // The per-caller limiter of app/lib/http/rate-limit.ts, addressed by
      // idFromName(`${bucket}:${key}`). Its class is site-runtime's
      // RateLimiter under Foxhound's old class name (workers/app.ts), so the
      // namespace stays (RULES.md 3.13). Sign-in and signup use
      // AUTH_RATE_LIMITER below (J52).
      RATE_LIMITER: bindings.durableObject({
        worker: "foxhound",
        exportName: "RateLimiterDurableObject",
      }),
      // The sign-in and signup limiter: site-runtime's RateLimiter class
      // (Q5, RULES.md 4.10), exported from workers/app.ts. One instance per
      // "auth:<ip>" or "signup:<ip>" (app/lib/auth/rate-limit.server.ts).
      AUTH_RATE_LIMITER: bindings.durableObject({
        worker: "foxhound",
        exportName: "RateLimiter",
      }),
      // The merchant MCP's append-only tool-call log beside mcp_calls:
      // site-runtime's ToolCallLog, exported from workers/app.ts
      // (app/lib/mcp/call-log.server.ts).
      TOOL_CALL_LOG: bindings.durableObject({
        worker: "foxhound",
        exportName: "ToolCallLog",
      }),
      // The deployed version's upload time, which /health's cron check uses to hold back a job that has not had its first
      // window since the deploy (app/routes/health.ts).
      CF_VERSION_METADATA: bindings.versionMetadata(),
      // The CSP report sink's limit (site-runtime ./worker): 60 reports a minute per caller address, the network's one
      // setting; over it, or with no binding, a report is dropped (still 204). The namespace id is Foxhound's own
      // (dei 7201, Foxing 7717, Carrel 7703).
      CSP_REPORT_RATE_LIMIT: bindings.rateLimit({
        namespace: "7718",
        simple: { limit: 60, period: 60 },
      }),
    },
    // DO lifecycle: declarative exports. Lifecycle changes (delete, rename,
    // transfer) happen by editing this map. Gradual deploys are not offered for a
    // Worker with these, so the deploy ships at 0.
    exports: {
      // The edge page cache's two entrypoints (see "cache" above).
      default: exports.worker({ cache: { enabled: false } }),
      Renderer: exports.worker({ cache: { enabled: true } }),
      MoneyWriteDurableObject: exports.durableObject({ storage: "sqlite" }),
      CronLockDurableObject: exports.durableObject({ storage: "sqlite" }),
      CronTickerDurableObject: exports.durableObject({ storage: "sqlite" }),
      RateLimiterDurableObject: exports.durableObject({ storage: "sqlite" }),
      RateLimiter: exports.durableObject({ storage: "sqlite" }),
      ToolCallLog: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
