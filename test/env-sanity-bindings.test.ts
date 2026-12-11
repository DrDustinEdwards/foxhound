import { describe, expect, it } from "vitest";

import config from "../cloudflare.config";
import { getEnvSanity } from "~/lib/admin/operations.server";

// Derives the truth from cloudflare.config.ts so the sanity list can neither claim a binding that is not
// declared nor omit one that is.

/** Every resource binding cloudflare.config.ts declares: the entries of `worker.env` that are not plain text vars. */
function declaredBindings(): Set<string> {
  return new Set(
    Object.entries(config.worker.env ?? {}).flatMap(([name, binding]) =>
      binding.type === "text" ? [] : [name],
    ),
  );
}

describe("env sanity: no phantom bindings", () => {
  it("every row getEnvSanity calls a binding is declared in cloudflare.config.ts", () => {
    const declared = declaredBindings();
    const claimed = getEnvSanity({} as Env)
      .filter((r) => r.kind === "binding")
      .map((r) => r.name);
    const phantoms = claimed.filter((n) => !declared.has(n));
    expect(phantoms).toEqual([]);
  });

  it("every binding cloudflare.config.ts declares appears in the sanity list", () => {
    const declared = declaredBindings();
    const claimed = new Set(
      getEnvSanity({} as Env)
        .filter((r) => r.kind === "binding")
        .map((r) => r.name),
    );
    const missing = [...declared].filter((n) => !claimed.has(n));
    expect(missing).toEqual([]);
  });
});
