import { rateLimiterOf } from "~/lib/bindings.server";
import { standardSiteApi, type MaintenanceRun, type SiteApi } from "@dustinedwards/site-api";
import { notFoundReport } from "@dustinedwards/site-runtime/not-found";

import { getDb } from "~/db";
import { INDEXNOW_KEY } from "~/lib/seo/indexnow-key";
import { SITE_ORIGIN } from "~/lib/seo/jsonld";

import { carrelAdapter } from "./adapter.server";
import type { RenderDocument } from "./post-preview.server";
import { blogMediaAdapter } from "./media-adapter.server";

// Mounts site-api at /api/carrel/v1, and its preview links at /preview/<token>.
// The guard order is the package's: prefix, rate limit (on RATE_LIMITER), key, route.

/**
 * One site-api over the blog, for a Carrel request and for the cron alike:
 * site-api's standard store (drizzle/migrations/0064_site_api_store.sql) and
 * hooks. The store makes every write safe to send again under its change id,
 * keeps the preview links and the webmentions each post sent, and holds a
 * failed hook for the cron to retry.
 */
export function carrelSiteApi(env: Env, renderDocument?: RenderDocument): SiteApi {
  const db = getDb(env);
  return standardSiteApi({
    db: env.DB,
    // The blog's media library rides beside the posts
    // (media-adapter.server.ts), and the 404s the shared Worker counts beside
    // both, for Carrel's report.
    adapter: {
      ...carrelAdapter(db, { renderDocument }),
      media: blogMediaAdapter(env, db),
      insight: { notFound: (options) => notFoundReport(env.DB, options) },
    },
    key: env.CARREL_SITE_KEY,
    limiter: rateLimiterOf(env),
    indexNow: { origin: SITE_ORIGIN, key: INDEXNOW_KEY },
    hooks: (standard) => [standard.indexNow, standard.webmention],
  });
}

/**
 * The site-api-maintenance cron (app/lib/cron/registry.ts): runs the hooks that
 * failed earlier again and empties the trash of posts 30 days in it. Carrel
 * holds scheduled posts and sends each at its time, so nothing goes live here.
 */
export function runBlogMaintenance(env: Env): Promise<MaintenanceRun> {
  return carrelSiteApi(env).runMaintenance();
}
