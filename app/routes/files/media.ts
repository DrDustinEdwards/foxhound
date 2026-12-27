import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { imageVersion } from "@dustinedwards/site-runtime/image";
import { images, UPLOAD_KEY } from "~/lib/media/images";
import { mediaRow } from "~/lib/media/store.server";

import type { Route } from "./+types/media";

// The blog's media library files, through site-runtime ./image's serve. No SVG is ever stored, so no picture here can carry script.
// IMMUTABLE ONLY WHEN VERSIONED (`?v=`, from the row's SHA-256, mediaUrl): an unversioned or stale address would outlive new bytes under the same key, so it gets five minutes.
const UNVERSIONED_CACHE_CONTROL = "public, max-age=300";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  // The DOM lib does not declare `caches.default`.
  const cache = (caches as typeof caches & { default: Cache }).default;
  return images.serve(request, {
    // Only an upload's own key is read, so revisions/ is never served.
    read: (key) => (UPLOAD_KEY.test(key) ? env.MEDIA.get(key) : Promise.resolve(null)),
    images: env.IMAGES,
    cache,
    cacheControl: async ({ url, key }) => {
      const version = url.searchParams.get("v");
      const current = version
        ? imageVersion((await mediaRow(getDb(env), key))?.sha256) === version
        : false;
      return current ? undefined : UNVERSIONED_CACHE_CONTROL;
    },
  });
}
