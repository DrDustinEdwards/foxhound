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
    // Single environment, workers.dev off so no second origin serves it. D1 "foxhound" is production: every remote command naming it is a production write.
    workersDev: false,
    domains: ["foxhoundapp.com", "www.foxhoundapp.com"],
    // The daily run syncs every account's Intelligence in one invocation; the default 10,000 subrequests runs out after a few large merchants.
    limits: {
      subrequests: 1000000,
    },
    // D1 answers from Denver; without placement each query crossed from the reader's colo (60+ ms from the US coasts). This region is the closest.
    placement: {
      region: "azure:westcentralus",
    },
    // WORKERS CACHE. The default export has it DISABLED, so it runs on every request and decides what is served; the Renderer entrypoint has it on and gets only an anonymous GET of a public page or files route (app/lib/http/cache-policy.ts). Caching the whole Worker once served a stored anonymous page to a signed-in request: code cannot govern a hit. Vary: Cookie is the second lock.
    // A stored page carries no CSP nonce and no cookie, and every Carrel write purges its "pages" tag from inside the Renderer (a purge reaches only its own entrypoint's cache).
    // COST, accepted: with caching on, static asset requests are billed too (developers.cloudflare.com/workers/cache/).
    // cross_version_cache stays false, so every deploy resets the cache.
    cache: {
      enabled: true,
    },
    // Every invocation logged, without its query string, where /api/v1/customers has an email; one trace in ten.
    observability: {
      enabled: true,
      redactQueryString: true,
      headSamplingRate: 1,
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
    // No HTTP cron surface. These schedules MUST match the CRON_SCHEDULE_* constants: a registry schedule missing here never fires, and a test guards it.
    // MON is written out because Cloudflare numbers weekdays 1 = Sunday. "* * * * *" is site-api-maintenance; the five-minute ticker runs it too (~/lib/cron/ticker.ts).
    triggers: [
      triggers.scheduled({ schedule: "*/5 * * * *" }),
      triggers.scheduled({ schedule: "0 3 * * *" }),
      triggers.scheduled({ schedule: "0 4 1 * *" }),
      triggers.scheduled({ schedule: "0 8 * * MON" }),
      triggers.scheduled({ schedule: "0 9 1 * *" }),
      triggers.scheduled({ schedule: "0 9 * * *" }),
      triggers.scheduled({ schedule: "* * * * *" }),
      // Monthly audit queue: one account per invocation (maxBatchSize 1), so a large account spends its own subrequest budget. retryDelay spreads deliveries so a short outage cannot use every attempt. No dead-letter queue: audit_digest_runs keeps the error and the last attempt alerts. The anonymous audit's delayed grant revoke rides this queue too.
      triggers.queue({
        name: "foxhound-audit",
        maxBatchSize: 1,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 60,
        maxConcurrency: 5,
      }),
      // Bounces and complaints, from the Email Sending event subscription on send.foxhoundapp.com. No dead-letter queue: an exhausted event is dropped.
      triggers.queue({
        name: "foxhound-email-events",
        maxBatchSize: 10,
        maxBatchTimeout: 30,
        maxRetries: 3,
      }),
    ],
    env: {
      // Canonical origin for Better Auth and Stripe Connect redirects.
      BETTER_AUTH_URL: bindings.text("https://foxhoundapp.com"),
      // Turnstile site key (public). The check runs only when TURNSTILE_SECRET_KEY is also set.
      TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAAFsFHhwjNpVpV-tg"),
      // /health's `sha`. Empty for a local build.
      DEPLOY_SHA: bindings.text(process.env.GITHUB_SHA ?? ""),
      // The extension in the Chrome Web Store; a local build (extension/README.md) has its own id.
      CAPTURE_EXTENSION_ID: bindings.text(
        process.env.CAPTURE_EXTENSION_ID ?? "bhinlaiepojpnpdiloobgilmcmifiikj",
      ),
      DB: bindings.d1({
        name: "foxhound",
        id: "3ad240ed-de30-4684-a181-1da33ea08b65",
      }),
      // Nightly D1 dumps.
      BACKUPS: bindings.r2({ name: "foxhound-backups" }),
      // Merchant dispute evidence files.
      EVIDENCE: bindings.r2({ name: "foxhound-dispute-evidence" }),
      // Blog pictures, public at /media/<key>, plus earlier bytes under revisions/, never served. Its own bucket because the others must hold no public files.
      // THE BUCKET MUST EXIST BEFORE THIS DEPLOYS (a merge to main deploys).
      MEDIA: bindings.r2({ name: "foxhound-media" }),
      // Merchant MCP tool-call log copies; a lock rule on tool-calls/ keeps a copy from being changed or removed. THE BUCKET MUST EXIST BEFORE THIS DEPLOYS.
      AUDIT_BUCKET: bindings.r2({ name: "foxhound-tool-calls" }),
      // Through site-runtime ./image only, with a closed width set so billed transforms are bounded.
      IMAGES: bindings.images({}),
      // No destination allowlist: dunning mail goes to arbitrary merchant customers. allowedSenderAddresses IS set, so no bug can send from an arbitrary `from`; add a new sender here first.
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
      // Runs the "*/5" jobs by alarm, because Cloudflare stopped firing that trigger on 2026-10-23. Armed from scheduled() and queue(), never fetch().
      CRON_TICKER: bindings.durableObject({
        worker: "foxhound",
        exportName: "CronTickerDurableObject",
      }),
      // site-runtime's RateLimiter under Foxhound's old class name, so the namespace stays. Sign-in and signup use AUTH_RATE_LIMITER.
      RATE_LIMITER: bindings.durableObject({
        worker: "foxhound",
        exportName: "RateLimiterDurableObject",
      }),
      // One instance per "auth:<ip>" or "signup:<ip>".
      AUTH_RATE_LIMITER: bindings.durableObject({
        worker: "foxhound",
        exportName: "RateLimiter",
      }),
      // The merchant MCP's append-only tool-call log.
      TOOL_CALL_LOG: bindings.durableObject({
        worker: "foxhound",
        exportName: "ToolCallLog",
      }),
      // The deployed version's upload time, so /health's cron check holds back a job that has not had a window since the deploy.
      CF_VERSION_METADATA: bindings.versionMetadata(),
      // The CSP report sink's limit; over it, or unbound, a report is dropped.
      CSP_REPORT_RATE_LIMIT: bindings.rateLimit({
        namespace: "7718",
        simple: { limit: 60, period: 60 },
      }),
    },
    // Lifecycle changes (delete, rename, transfer) are made by editing this map.
    exports: {
      // See "cache" above.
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
