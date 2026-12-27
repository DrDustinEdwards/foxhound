import { previewContext } from "@dustinedwards/site-runtime/context";

import type { BlogPost } from "~/lib/blog/queries.server";

// Set only on Carrel's in-process preview render (workers/app.ts), never on a reader's request.
export const draftPostContext = previewContext<BlogPost>();
