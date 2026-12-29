import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import { integrations } from "~/db/schema";
import { EVENT_TYPES } from "~/lib/integrations/events";
import type { IntegrationConfig } from "~/lib/integrations/store.server";
import { encryptToken } from "~/lib/stripe/encryption";

export const ENCRYPTION = { ENCRYPTION_KEY: "a".repeat(64) } as unknown as Env;

export const SECRET = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;

/** A connected tool listening to every event. */
export async function addTool(
  sqlite: Database.Database,
  values: Partial<typeof integrations.$inferInsert> = {},
  config: IntegrationConfig = { url: "https://hooks.example.com/in", secret: SECRET },
): Promise<string> {
  const row = {
    id: "int_1",
    accountId: "acct_1",
    kind: "webhook",
    label: "hooks.example.com",
    events: [...EVENT_TYPES] as string[],
    sealedConfig: await encryptToken(ENCRYPTION, JSON.stringify(config)),
    createdAt: new Date(),
    ...values,
  };
  drizzle(sqlite).insert(integrations).values(row).run();
  return row.id;
}
