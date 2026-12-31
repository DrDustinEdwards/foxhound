// Model-suggested tags and alt text for a library picture. A suggestion reaches a file only when an editor accepts
// it in Carrel. Only blog pictures are sent, no merchant data. Each call is written to
// ai_calls; a write that fails is logged and the suggestion still returned.

import { mediaSuggester } from "@dustinedwards/site-api";

import { getDb } from "~/db";
import { buildAiCallRow, promptTokens } from "~/lib/ai/cost";
import { errorMessage } from "@dustinedwards/site-runtime/log";

export const suggestMediaMeta = mediaSuggester<Env>({
  app: "foxhound",
  describe: "in a blog about failed payments and subscription billing",
  async afterCall(env, usage, id) {
    try {
      await buildAiCallRow(getDb(env), {
        accountId: null,
        source: "media-suggest",
        model: usage.model,
        promptTokens: promptTokens(usage),
        completionTokens: usage.output,
        relatedId: id ?? null,
        createdAt: new Date(),
      });
    } catch (err) {
      console.error("ai_calls write failed for media-suggest:", errorMessage(err));
    }
  },
});
