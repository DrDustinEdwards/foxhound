import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "~/db";
import { stripeConnections } from "~/db";
import { readVoiceSamples, storeVoiceSamples } from "~/lib/recovery/voice-samples";

import {
  buildBrandVoiceUpdate,
  buildVoiceSamplesUpdate,
  buildCategoryVoicesUpdate,
  buildSenderSettingsUpdate,
  ownConnection,
} from "./persist.server";
import { isValidReplyToEmail, REPLY_TO_EMAIL_MAX_LENGTH } from "./reply-to";
import { parseUpdatePageUrl, UPDATE_PAGE_URL_MAX_LENGTH } from "./update-page";
import { SENDER_NAME_MAX_LENGTH } from "./sender-name";
import { asOptionalText, asVoice } from "./setting-input";
import { type ApplyResult, type WriteTrace, commit } from "./apply.server";

interface SenderNameState {
  connectionId: string;
  senderName: string | null;
  /** Only when the caller sent the field. */
  replyToEmail?: string | null;
  updatePageUrl?: string | null;
}

export async function applySenderName(
  db: Db,
  accountId: string,
  input: {
    connectionId: unknown;
    senderName: unknown;
    replyToEmail?: unknown;
    updatePageUrl?: unknown;
  },
  trace?: WriteTrace,
): Promise<ApplyResult<SenderNameState>> {
  const connectionId = typeof input.connectionId === "string" ? input.connectionId.trim() : "";
  if (!connectionId) {
    return { ok: false, error: "Connect Stripe before setting a sender name." };
  }

  const senderName = asOptionalText(input.senderName);
  if (senderName && senderName.length > SENDER_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Sender name must be ${SENDER_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }

  const writesReplyTo = input.replyToEmail !== undefined;
  const replyToEmail = writesReplyTo ? asOptionalText(input.replyToEmail) : undefined;
  if (replyToEmail && replyToEmail.length > REPLY_TO_EMAIL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Reply-to email must be ${REPLY_TO_EMAIL_MAX_LENGTH} characters or fewer.`,
    };
  }
  if (replyToEmail && !isValidReplyToEmail(replyToEmail)) {
    return { ok: false, error: "Enter a valid reply-to email address." };
  }

  const writesPage = input.updatePageUrl !== undefined;
  const pageText = writesPage ? asOptionalText(input.updatePageUrl) : null;
  if (pageText && pageText.length > UPDATE_PAGE_URL_MAX_LENGTH) {
    return {
      ok: false,
      error: `Update payment page must be ${UPDATE_PAGE_URL_MAX_LENGTH} characters or fewer.`,
    };
  }
  const updatePageUrl = pageText ? parseUpdatePageUrl(pageText) : null;
  if (pageText && !updatePageUrl) {
    return {
      ok: false,
      error: "Update payment page must be a full web address that starts with https://.",
    };
  }

  const owned = await db
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(ownConnection(accountId, connectionId))
    .limit(1);
  if (owned.length === 0) {
    return { ok: false, error: "Connect Stripe before setting a sender name." };
  }

  const fields = ["sender_name"];
  if (writesReplyTo) fields.push("reply_to_email");
  if (writesPage) fields.push("update_page_url");
  await commit(
    db,
    accountId,
    fields,
    buildSenderSettingsUpdate(db, accountId, connectionId, {
      senderName,
      replyToEmail,
      updatePageUrl: writesPage ? updatePageUrl : undefined,
    }),
    trace,
  );
  const state: SenderNameState = { connectionId, senderName };
  if (writesReplyTo) state.replyToEmail = replyToEmail ?? null;
  if (writesPage) state.updatePageUrl = updatePageUrl;
  return { ok: true, fields, state };
}

interface BrandVoiceState {
  connectionId: string;
  general: string | null;
  soft: string | null;
  expired: string | null;
  network: string | null;
  fraud: string | null;
  /** As they will be read back. */
  samples: string[];
}

/** Naming each column IS the allowlist. */
const BRAND_VOICE_COLUMNS = {
  general: "brand_voice",
  soft: "brand_voice_soft",
  expired: "brand_voice_expired",
  network: "brand_voice_network",
  fraud: "brand_voice_fraud",
} as const;

type BrandVoiceKey = keyof typeof BRAND_VOICE_COLUMNS;

const NO_CONNECTION_FOR_VOICE = "Connect Stripe before setting a brand voice.";

/** ABSENT MEANS LEAVE ALONE; EMPTY MEANS CLEAR: an omitted tool argument must not wipe what was set in the UI. */
export async function applyBrandVoice(
  db: Db,
  accountId: string,
  input: {
    connectionId: unknown;
    general?: unknown;
    soft?: unknown;
    expired?: unknown;
    network?: unknown;
    fraud?: unknown;
    /** Absent leaves them alone; a list of empty boxes clears them. */
    samples?: unknown;
  },
  trace?: WriteTrace,
): Promise<ApplyResult<BrandVoiceState>> {
  const connectionId = typeof input.connectionId === "string" ? input.connectionId.trim() : "";
  if (!connectionId) return { ok: false, error: NO_CONNECTION_FOR_VOICE };

  const found = await db
    .select({
      general: stripeConnections.brandVoice,
      soft: stripeConnections.brandVoiceSoft,
      expired: stripeConnections.brandVoiceExpired,
      network: stripeConnections.brandVoiceNetwork,
      fraud: stripeConnections.brandVoiceFraud,
      samples: stripeConnections.brandVoiceSamples,
    })
    .from(stripeConnections)
    .where(ownConnection(accountId, connectionId))
    .limit(1);
  if (found.length === 0) return { ok: false, error: NO_CONNECTION_FOR_VOICE };
  const stored = found[0];

  const fields: string[] = [];
  let tooLong: string | null = null;
  const resolve = (key: BrandVoiceKey): string | null => {
    const supplied = input[key];
    if (supplied === undefined) return stored[key];
    fields.push(BRAND_VOICE_COLUMNS[key]);
    const text = asVoice(supplied);
    if (!text.ok) tooLong = text.error;
    return text.ok ? text.value : null;
  };

  const state: BrandVoiceState = {
    connectionId,
    general: resolve("general"),
    soft: resolve("soft"),
    expired: resolve("expired"),
    network: resolve("network"),
    fraud: resolve("fraud"),
    samples: readVoiceSamples(stored.samples),
  };
  if (tooLong) return { ok: false, error: tooLong };
  let storedSamples = stored.samples;
  if (input.samples !== undefined) {
    if (!Array.isArray(input.samples))
      return { ok: false, error: "Sample emails must be a list of texts." };
    fields.push("brand_voice_samples");
    storedSamples = storeVoiceSamples(input.samples);
    state.samples = readVoiceSamples(storedSamples);
  }

  // Only the columns sent are written, so a save of one voice never rewrites another from an earlier read.
  const sent = (key: BrandVoiceKey) => (input[key] === undefined ? undefined : state[key]);
  const writes: BatchItem<"sqlite">[] = [];
  if ([input.soft, input.expired, input.network, input.fraud].some((v) => v !== undefined)) {
    writes.push(
      buildCategoryVoicesUpdate(db, accountId, connectionId, {
        soft: sent("soft"),
        expired: sent("expired"),
        network: sent("network"),
        fraud: sent("fraud"),
      }),
    );
  }
  if (input.general !== undefined) {
    writes.push(buildBrandVoiceUpdate(db, accountId, connectionId, state.general));
  }
  if (input.samples !== undefined) {
    writes.push(buildVoiceSamplesUpdate(db, accountId, connectionId, storedSamples));
  }
  if (writes.length > 0) {
    await commit(
      db,
      accountId,
      fields,
      writes as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
      trace,
    );
  }
  return { ok: true, fields, state };
}
