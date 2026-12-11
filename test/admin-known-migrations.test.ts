import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { KNOWN_MIGRATIONS } from "~/lib/admin/operations.server";

// KNOWN_MIGRATIONS comes from drizzle's journal; the expectation is the directory itself.

const MIGRATIONS_DIR = fileURLToPath(new URL("../drizzle/migrations", import.meta.url));

function migrationFilesOnDisk(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

describe("KNOWN_MIGRATIONS", () => {
  it("lists every migration file on disk, in order, and nothing else", () => {
    const onDisk = migrationFilesOnDisk();
    expect(onDisk.length).toBeGreaterThan(0);
    expect([...KNOWN_MIGRATIONS]).toEqual(onDisk);
  });
});
