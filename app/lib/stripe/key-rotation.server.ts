import { and, eq, isNotNull } from "drizzle-orm";

import type { Db } from "~/db/client";
import { accounts, integrations, stripeConnections } from "~/db/schema";
import { keyIdOf, loadKeyring, reencryptToken } from "~/lib/stripe/encryption";

// The re-encrypt step of a key rotation (encryption.ts). NEVER LOGS A TOKEN, plaintext or
// ciphertext: a report carries counts, row ids and error messages only.

export interface RotationReport {
  /** Connections holding a non-null token. */
  scanned: number;
  /** Rewritten onto the active key this run. */
  rewritten: number;
  /** Already on the active key, so nothing to do. */
  alreadyActive: number;
  /** Connection ids that could not be re-encrypted, with the reason. No token material. */
  failures: { connectionId: string; reason: string }[];
  activeKeyId: string;
}

/** So ENCRYPTION_KEYS_OLD can be dropped. */
export async function reencryptConnectionTokens(env: Env, db: Db): Promise<RotationReport> {
  // Loaded up front so a broken keyring fails before any row is rewritten.
  const keyring = loadKeyring(env);
  const rows = await db
    .select({ id: stripeConnections.id, token: stripeConnections.stripeAccessToken })
    .from(stripeConnections)
    .where(isNotNull(stripeConnections.stripeAccessToken));
  return reencryptRows(env, keyring.activeId, rows, async (id, current, next) => {
    await db
      .update(stripeConnections)
      .set({ stripeAccessToken: next })
      .where(and(eq(stripeConnections.id, id), eq(stripeConnections.stripeAccessToken, current)));
  });
}

/** The same for the sending domains' DKIM keys. */
export async function reencryptDkimKeys(env: Env, db: Db): Promise<RotationReport> {
  const keyring = loadKeyring(env);
  const rows = await db
    .select({ id: stripeConnections.id, token: stripeConnections.senderDkimPrivateKey })
    .from(stripeConnections)
    .where(isNotNull(stripeConnections.senderDkimPrivateKey));
  return reencryptRows(env, keyring.activeId, rows, async (id, current, next) => {
    await db
      .update(stripeConnections)
      .set({ senderDkimPrivateKey: next })
      .where(
        and(eq(stripeConnections.id, id), eq(stripeConnections.senderDkimPrivateKey, current)),
      );
  });
}

/** The same for the sealed Slack webhook URLs, which share the keyring: a rotation is done only when all four report
 *  zero failures. `connectionId` in the report carries the account id here. */
export async function reencryptSlackWebhooks(env: Env, db: Db): Promise<RotationReport> {
  const keyring = loadKeyring(env);
  const rows = await db
    .select({ id: accounts.id, token: accounts.slackWebhookUrl })
    .from(accounts)
    .where(isNotNull(accounts.slackWebhookUrl));
  return reencryptRows(env, keyring.activeId, rows, async (id, current, next) => {
    await db
      .update(accounts)
      .set({ slackWebhookUrl: next })
      .where(and(eq(accounts.id, id), eq(accounts.slackWebhookUrl, current)));
  });
}

/** The same for the connected tools' addresses, signing secrets and tokens. */
export async function reencryptIntegrations(env: Env, db: Db): Promise<RotationReport> {
  const keyring = loadKeyring(env);
  const rows = await db
    .select({ id: integrations.id, token: integrations.sealedConfig })
    .from(integrations);
  return reencryptRows(env, keyring.activeId, rows, async (id, current, next) => {
    await db
      .update(integrations)
      .set({ sealedConfig: next })
      .where(and(eq(integrations.id, id), eq(integrations.sealedConfig, current)));
  });
}

async function reencryptRows(
  env: Env,
  activeKeyId: string,
  rows: { id: string; token: string | null }[],
  // Writes only where the value is still the one read: a token replaced meanwhile is already on the active key.
  write: (id: string, current: string, next: string) => Promise<void>,
): Promise<RotationReport> {
  const report: RotationReport = {
    scanned: rows.length,
    rewritten: 0,
    alreadyActive: 0,
    failures: [],
    activeKeyId,
  };

  for (const row of rows) {
    const current = row.token;
    if (!current) continue;

    if (keyIdOf(current) === activeKeyId) {
      report.alreadyActive += 1;
      continue;
    }

    try {
      const next = await reencryptToken(env, current);
      if (next === null) {
        report.alreadyActive += 1;
        continue;
      }
      await write(row.id, current, next);
      report.rewritten += 1;
    } catch (err) {
      // The message is the failure reason, never the value that failed.
      report.failures.push({
        connectionId: row.id,
        reason: err instanceof Error ? err.message : "re-encrypt failed",
      });
    }
  }

  return report;
}
