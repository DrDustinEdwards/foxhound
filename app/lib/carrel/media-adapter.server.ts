import { slugify } from "@drdustinedwards/site-helpers/slug";
import {
  RefusedError,
  d1MediaStore,
  mediaLibrary,
  type MediaAdapter,
  type MediaKeyInput,
  PICTURE_RESIZE,
} from "@dustinedwards/site-api";

import type { Db } from "~/db";
import { EXTENSIONS, UPLOAD_KEY, mediaUrl } from "~/lib/media/images";
import { suggestMediaMeta } from "~/lib/media/suggest.server";
import { mediaUses } from "~/lib/media/usage.server";

// Carrel's media group over the R2 bucket MEDIA and site-api's index tables. Carrel is the only writer; nothing here
// touches a merchant table, Stripe or money.

/** No SVG: it can carry script. */
const LIMITS = { maxBytes: 20 * 1024 * 1024, types: Object.keys(EXTENSIONS) };

/** Hash characters in a key, more on each clash. */
const HASH_LENGTHS = [8, 12, 16, 64];

/**
 * The only keys the media route serves (UPLOAD_KEY), so nothing else in the bucket (revisions/) is ever public.
 */
function uploadKey(file: MediaKeyInput, attempt: number): string {
  const length = HASH_LENGTHS[attempt - 1];
  if (!length)
    throw new RefusedError(
      "A file with these bytes is already stored under every address this upload could take.",
    );
  const name = slugify(file.filename.replace(/\.[^.]*$/, ""), { max: 60 }) || "picture";
  const key = `${file.at.slice(0, 4)}/${file.at.slice(5, 7)}/${name}-${file.sha256.slice(0, length)}.${EXTENSIONS[file.contentType]}`;
  if (!UPLOAD_KEY.test(key))
    throw new RefusedError(`${file.filename} cannot be stored under a library address.`);
  return key;
}

export function blogMediaAdapter(env: Env, db: Db): MediaAdapter {
  return mediaLibrary({
    store: d1MediaStore(env.DB),
    bucket: env.MEDIA,
    images: env.IMAGES,
    limits: LIMITS,
    url: (key) => mediaUrl(key),
    key: uploadKey,
    resize: PICTURE_RESIZE,
    // One read of the posts answers every key (usage.server.ts).
    usage: () => mediaUses(db),
    // In the served bucket, but the media route serves only UPLOAD_KEY.
    history: { prefix: "revisions/" },
    suggest: (picture, id) => suggestMediaMeta(env, picture, id),
  });
}
