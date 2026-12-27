import { defineImages, imageVersion } from "@dustinedwards/site-runtime/image";

// Blog pictures: the post attributes and the serving route share one closed set of widths, so a linked width is
// never a 400 and an unlinked one never a billed transform.

/** The post column is 680 CSS px wide; the featured post fills half the 1280 px band, or the page under 1024 px. */
export const images = defineImages({
  uses: {
    content: { layout: "constrained", width: 680 },
    featured: {
      layout: "constrained",
      width: 976,
      sizes: "(min-width: 1280px) 592px, (min-width: 1024px) calc(50vw - 48px), calc(100vw - 48px)",
    },
  },
  // Share crop and Article image set for structured data.
  shareImages: true,
});

const MEDIA_PATH = "/media/";

/** `<year>/<month>/<name>-<8 hex>.<ext>`. The route serves only these, so nothing else in the bucket is public. */
export const UPLOAD_KEY = /^\d{4}\/\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\.(?:jpg|png|webp|avif|gif)$/;

export const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
};

/** `?v=` names these bytes, served immutable for a year: a replace or revert is a new address. */
export const mediaUrl = (key: string, sha256?: string) =>
  `${MEDIA_PATH}${key}${sha256 ? `?v=${imageVersion(sha256)}` : ""}`;

/** How a post names a library file: `/media/<key>` or this site's full URL. */
export const MEDIA_ADDRESSES = {
  origins: ["https://foxhoundapp.com", "https://www.foxhoundapp.com"],
};
