// Blog posts render through Prelum. The no-math build: posts quote prices, so `$` stays text.
//
// Diagrams are inlined, because an <img> cannot read the page's colors.

import { ContentError, RENDER_VERSION, render } from "@drdustinedwards/site-helpers/render/nomath";
import { keyOfAddress, keysAtAddresses } from "@dustinedwards/site-runtime/image";

import type { Db } from "~/db";
import { MEDIA_ADDRESSES, images, mediaUrl } from "~/lib/media/images";
import { mediaRow, mediaRowsByKey, type MediaRow } from "~/lib/media/store.server";

import { BLOG_DIAGRAMS } from "./diagrams";
import { resolvePostLink, type BlogPostSummary } from "./queries.server";

export interface TocItem {
  level: 2 | 3;
  text: string;
  id: string;
}

// A post's pictures are the media library's (/media/<key>), written with srcset and AVIF and WebP sources.
type LibraryPicture = Pick<MediaRow, "key" | "width" | "height" | "focus" | "sha256">;

function mediaOptions(pictures: Map<string, LibraryPicture>) {
  const resolveImage = async (src: string): Promise<{ width: number; height: number }> => {
    const key = keyOfAddress(src, MEDIA_ADDRESSES);
    const picture = key ? pictures.get(key) : undefined;
    if (picture?.width && picture.height) return { width: picture.width, height: picture.height };
    throw new ContentError(
      "post",
      key
        ? `${src} is not in the media library; upload it there first`
        : `${src} is not an image this site serves; use a media library picture (/media/...)`,
    );
  };
  const imageProps = (src: string) => {
    const key = keyOfAddress(src, MEDIA_ADDRESSES);
    const picture = key ? pictures.get(key) : undefined;
    if (!picture) return null;
    const attrs = images.attributes(
      {
        src: mediaUrl(picture.key, picture.sha256),
        width: picture.width,
        height: picture.height,
        focus: picture.focus,
      },
      "content",
    );
    if (!attrs.srcset) return null;
    return {
      srcSet: attrs.srcset,
      sizes: attrs.sizes,
      href: mediaUrl(picture.key, picture.sha256),
      sources: attrs.sources.map((source) => ({ type: source.type, srcSet: source.srcset })),
    };
  };
  return {
    resolveImage,
    media: { keyOf: (src: string) => keyOfAddress(src, MEDIA_ADDRESSES), imageProps },
  };
}

/**
 * A post's cover: image attributes for `use` and, for a media library file, its versioned original for the share card.
 * A cover from elsewhere is its own address, unsized. Null for no cover.
 */
export async function coverPicture(
  db: Db,
  post: Pick<BlogPostSummary, "coverImageUrl" | "coverImageAlt" | "title">,
  use: "content" | "featured",
) {
  if (!post.coverImageUrl) return null;
  const key = keyOfAddress(post.coverImageUrl, MEDIA_ADDRESSES);
  const row = key ? await mediaRow(db, key) : null;
  const src = row ? mediaUrl(row.key, row.sha256) : post.coverImageUrl;
  const alt = post.coverImageAlt ?? post.title;
  return {
    alt,
    picture: images.attributes(
      row
        ? {
            src,
            width: row.width,
            height: row.height,
            focus: row.focus,
            placeholder: row.placeholder,
            color: row.color,
          }
        : { src, width: null, height: null },
      use,
    ),
    original: {
      url: src,
      width: row?.width ?? undefined,
      height: row?.height ?? undefined,
      type: row?.contentType,
      alt,
    },
    // Google's 16:9, 4:3 and 1:1 crops at 1200 wide around the focal point (site-relative).
    article: row
      ? images.articleImages({ src, width: row.width, height: row.height, focus: row.focus })
      : [],
  };
}

// A drawing's light and dark files.
const DIAGRAM_FIGURE =
  /^:::figure\{src="\/diagrams\/([a-z0-9-]+)-light-(\d+)x(\d+)\.svg" dark="\/diagrams\/\1-dark-\2x\3\.svg" alt="[^"]*"\}\r?\n:::$/gm;

// Removed drawings (unsourced figures): a body that still names one renders without it.
const RETIRED_DIAGRAMS = new Set(["nrr-calculation", "recovery-vs-smart-retries"]);

function diagramToken(index: number): string {
  return `XBLOGDIAGRAM${index}X`;
}

function inlineDiagram(slug: string): string {
  if (RETIRED_DIAGRAMS.has(slug)) return "";
  const svg = BLOG_DIAGRAMS[slug];
  if (!svg) {
    throw new ContentError("post", `${slug} is not a diagram this site draws`);
  }
  const titleId = `${slug}-title`;
  const descId = `${slug}-desc`;
  const drawing = svg
    .trim()
    .replace("<title>", `<title id="${titleId}">`)
    .replace("<desc>", `<desc id="${descId}">`);
  return `<figure class="blog-diagram" role="img" aria-labelledby="${titleId}" aria-describedby="${descId}">${drawing}</figure>`;
}

// Lift diagram figures out before Prelum, which would draw them as <img>s, and the sanitizer drops inline SVG. The
// tokens are stitched back afterwards.
function takeDiagramFigures(body: string): { body: string; slugs: string[] } {
  const slugs: string[] = [];
  const next = body.replace(DIAGRAM_FIGURE, (_match, slug: string) => {
    const token = diagramToken(slugs.length);
    slugs.push(slug);
    return `\n\n${token}\n\n`;
  });
  return { body: next, slugs };
}

function stitchDiagramFigures(html: string, slugs: string[]): string {
  return slugs.reduce((out, slug, index) => {
    const token = diagramToken(index);
    const figure = inlineDiagram(slug);
    const wrapped = `<p>${token}</p>`;
    if (out.includes(wrapped)) return out.split(wrapped).join(figure);
    return out.split(token).join(figure);
  }, html);
}

// A long code name (revocation_of_authorization) wraps after an underscore, never inside a word. Code blocks keep their lines.
function breakCodeNames(html: string): string {
  return html.replace(/<pre[\s\S]*?<\/pre>|<code>[^<]*<\/code>/g, (part) =>
    part.startsWith("<pre") ? part : part.replaceAll("_", "_<wbr>"),
  );
}

export async function renderPostBody(
  db: Db,
  body: string,
): Promise<{
  html: string;
  toc: TocItem[];
  version: string;
}> {
  const diagrams = takeDiagramFigures(body);
  const keys = [...keysAtAddresses(diagrams.body, MEDIA_ADDRESSES)];
  const pictures = new Map((await mediaRowsByKey(db, keys)).map((row) => [row.key, row]));
  const { resolveImage, media } = mediaOptions(pictures);
  const postLink = async (slug: string) => {
    const target = await resolvePostLink(db, slug);
    return target && { url: `/blog/${target.slug}`, title: target.title };
  };
  const rendered = await render({
    file: "post",
    body: diagrams.body,
    resolveImage,
    options: { media, postLink },
  });
  const html = stitchDiagramFigures(breakCodeNames(rendered.html), diagrams.slugs);
  const { toc } = rendered;
  // Goes on the body wrapper (data-render-version), so a page from an older pipeline, still edge-cached, can be told.
  return {
    html,
    toc: toc.map(({ depth, text, id }) => ({ level: depth === 2 ? 2 : 3, text, id })),
    version: RENDER_VERSION,
  };
}
