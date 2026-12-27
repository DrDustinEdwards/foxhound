// StrykerJS mutation baseline. Measurement only: not a gate, not in CI, not a dependency. About four hours, run locally in chunks, because Stryker saves only when a run finishes.
//   npm i --no-save @stryker-mutator/core@10.0.0 @stryker-mutator/vitest-runner@10.0.0
//   for c in db audit admin content core rest; do STRYKER_CHUNK=$c npx stryker run; done
//   npm run report:mutation
import { chunkedStryker } from "@dustinedwards/devkit/stryker";

const lib = (/** @type {string[]} */ ...dirs) => dirs.map((dir) => `app/lib/${dir}/**/*.ts`);

// `rest` is everything not named below.
export default chunkedStryker({
  all: ["app/lib/**/*.ts", "app/db/**/*.ts", "workers/**/*.ts"],
  chunks: {
    db: ["app/db/**/*.ts"],
    audit: lib("decline-codes", "audit"),
    admin: lib("admin", "intelligence"),
    content: lib("blog", "recovery", "mcp"),
    core: lib("cron", "auth", "marketing", "webhooks", "compare", "seo", "billing"),
  },
  exclude: ["app/lib/demo/**"],
  vitestConfig: "vitest.stryker.config.ts",
});
