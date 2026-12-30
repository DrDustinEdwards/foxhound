import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { and, desc, eq, isNull } from "drizzle-orm";

import { accounts, apiKeys, type Db } from "~/db";
import { generateSecret } from "~/lib/auth/mcp-tokens";
import { LISTED_KEY } from "~/lib/settings/api-keys.server";

// An integration key opens /api/v1 and nothing else, and /api/v1 takes nothing else. It is its own kind, not an MCP
// key, because it reads customers' full emails, which Settings promises an agent's key never does.

const INTEGRATION_KEY_PREFIX = "fox_api_";
export const INTEGRATION_KEY_SCOPE = "integration";

export async function createIntegrationKey(
  db: Db,
  accountId: string,
  label: string,
): Promise<string> {
  const token = `${INTEGRATION_KEY_PREFIX}${generateSecret()}`;
  await db.insert(apiKeys).values({
    accountId,
    keyHash: await sha256Hex(token),
    label,
    scope: INTEGRATION_KEY_SCOPE,
    createdAt: new Date(),
  });
  return token;
}

export function listIntegrationKeys(db: Db, accountId: string) {
  return db
    .select(LISTED_KEY)
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.accountId, accountId),
        eq(apiKeys.scope, INTEGRATION_KEY_SCOPE),
        isNull(apiKeys.revokedAt),
      ),
    )
    .orderBy(desc(apiKeys.createdAt));
}

/** The key's account, or null for a key that is unknown, revoked or of a closed account. */
export async function verifyIntegrationKey(db: Db, presented: string, now: Date) {
  if (!presented.startsWith(INTEGRATION_KEY_PREFIX)) return null;
  const [row] = await db
    .select({ keyId: apiKeys.id, accountId: accounts.id, accountName: accounts.name })
    .from(apiKeys)
    .innerJoin(accounts, eq(accounts.id, apiKeys.accountId))
    .where(
      and(
        eq(apiKeys.keyHash, await sha256Hex(presented)),
        eq(apiKeys.scope, INTEGRATION_KEY_SCOPE),
        isNull(apiKeys.revokedAt),
        isNull(accounts.cancelledAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  await db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, row.keyId));
  return row;
}

/** False once the key is revoked. */
export async function integrationKeyLive(db: Db, keyId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt)))
    .limit(1);
  return row !== undefined;
}
