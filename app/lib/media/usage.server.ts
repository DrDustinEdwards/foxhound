import type { MediaUse } from "@dustinedwards/site-api";
import { keysAtAddresses } from "@dustinedwards/site-runtime/image";

import { blogPosts, type Db } from "~/db";

import { MEDIA_ADDRESSES } from "./images";

// The media library's reference check: every place a blog post cites a library file (`/media/<key>` in its body or as
// its cover, published or draft). An image only in an update Carrel holds is not seen until it is sent. One read of the
// posts per call: cheaper than a reference table every post write would have to keep right.

export async function mediaUses(db: Db): Promise<Map<string, MediaUse[]>> {
  const posts = await db
    .select({
      id: blogPosts.id,
      title: blogPosts.title,
      body: blogPosts.body,
      cover: blogPosts.coverImageUrl,
    })
    .from(blogPosts);
  const uses = new Map<string, MediaUse[]>();
  const add = (key: string, use: MediaUse) => {
    const list = uses.get(key) ?? [];
    list.push(use);
    uses.set(key, list);
  };

  for (const post of posts) {
    const use = { type: "post", id: post.id, title: post.title.slice(0, 1000) } as const;
    for (const key of keysAtAddresses(post.body, MEDIA_ADDRESSES))
      add(key, { ...use, detail: "in the post" });
    for (const key of keysAtAddresses(post.cover, MEDIA_ADDRESSES))
      add(key, { ...use, detail: "the cover picture" });
  }
  return uses;
}
