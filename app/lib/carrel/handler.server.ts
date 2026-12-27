import { rateLimiterOf } from "~/lib/bindings.server";
import { standardSiteApi, type MaintenanceRun, type SiteApi } from "@dustinedwards/site-api";
import { notFoundReport } from "@dustinedwards/site-runtime/not-found";

import { getDb } from "~/db";
import { INDEXNOW_KEY } from "~/lib/seo/indexnow-key";
import { SITE_ORIGIN } from "~/lib/seo/jsonld";

import { carrelAdapter } from "./adapter.server";
import type { RenderDocument } from "./post-preview.server";
import { blogMediaAdapter } from "./media-adapter.server";

// Mounts site-api at /api/carrel/v1 and preview links at /preview/<token>.

/**
 * site-api over the blog, for Carrel requests and the cron. Its standard store makes every write safe to resend under
 * its change id and holds failed hooks for the cron to retry.
 */
export function carrelSiteApi(env: Env, renderDocument?: RenderDocument): SiteApi {
  const db = getDb(env);
  return standardSiteApi({
    db: env.DB,
    // Posts, the media library and the shared Worker's 404 counts.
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
 * The site-api-maintenance cron: retries failed hooks and empties posts 30 days in the trash. Carrel sends scheduled
 * posts itself.
 */
export function runBlogMaintenance(env: Env): Promise<MaintenanceRun> {
  return carrelSiteApi(env).runMaintenance();
}
