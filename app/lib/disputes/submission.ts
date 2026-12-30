import type Stripe from "stripe";

import { DISPUTE_EVIDENCE_MAX_TOTAL_BYTES } from "~/lib/constants";
import { evidenceKindLabel, type EvidenceFileUpload } from "~/lib/disputes/evidence-files";
import {
  STRIPE_EVIDENCE_FILE_FIELDS,
  STRIPE_EVIDENCE_TEXT_FIELDS,
  stagedEvidenceOf,
  type EvidenceField,
} from "~/lib/disputes/stripe-dispute";
import { type ConnectionCredential, reachConnection } from "~/lib/stripe/connection-client";

// Dispute evidence submission.
// The ONLY place stripe.disputes.update is called.

/** Written on the dispute by the same call that submits it, so a submission read back later is known to be Foxhound's
 *  and not one the merchant made in Stripe, which is never billed. */
const SUBMITTED_BY_KEY = "submitted_by";
const SUBMITTED_BY = "foxhound";
export type DisputeSubmitter = "foxhound" | "elsewhere";

type StripeEvidenceTextField = (typeof STRIPE_EVIDENCE_TEXT_FIELDS)[number];

/** An explicit allow-list, so a stray dispute_evidence.field_name can never reach Stripe. */
function isStripeTextField(name: string): name is StripeEvidenceTextField {
  return (STRIPE_EVIDENCE_TEXT_FIELDS as readonly string[]).includes(name);
}

/** Text Foxhound shows as fields of its own that Stripe has no text field for (its customer_communication takes only a
 *  file), so it is sent under a heading in uncategorized_text. */
const SENT_AS_NOTES: Record<string, string> = {
  subscription_information: "Subscription",
  customer_communication: "Emails sent to the customer about this payment",
};

/**
 * Map dispute_evidence rows (fieldName/fieldValue, the merchant-approved
 * package) to Stripe's evidence object. Pure. Blank values and any field name
 * outside the known Stripe evidence vocabulary are dropped rather than sent,
 * and so is evidence that came from Stripe, which the dispute already holds.
 */
export function buildStripeEvidencePayload(
  rows: { fieldName: string; fieldValue: string; fromStripe?: boolean }[],
): Stripe.DisputeUpdateParams.Evidence {
  const evidence: Partial<Record<StripeEvidenceTextField, string>> = {};
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.fieldName)) continue;
    seen.add(row.fieldName);
    if (row.fromStripe || !row.fieldValue.trim()) continue;
    if (isStripeTextField(row.fieldName)) evidence[row.fieldName] = row.fieldValue;
    else if (Object.hasOwn(SENT_AS_NOTES, row.fieldName))
      notes.push(`${SENT_AS_NOTES[row.fieldName]}:\n${row.fieldValue}`);
  }
  if (notes.length > 0) {
    evidence.uncategorized_text = [evidence.uncategorized_text, ...notes]
      .filter(Boolean)
      .join("\n\n");
  }
  return evidence;
}

/** `refused` is true when Stripe certainly did not take the submission, so the evidence may change again. */
export type DisputeSubmissionResult = { ok: true } | { ok: false; error: string; refused: boolean };

/** A Stripe field holds one file, so two of a kind, or a kind Stripe already holds, stops the submission. */
function assertOneFilePerKind(files: EvidenceFileUpload[], staged: EvidenceField[]): void {
  const taken = new Set(staged.map((field) => field.fieldName));
  for (const { kind } of files) {
    if (taken.has(kind)) {
      throw new Error(
        `Two files are marked "${evidenceKindLabel(kind)}" (counting any already in Stripe), and Stripe takes one. Remove one, or combine them into one PDF.`,
      );
    }
    taken.add(kind);
  }
}

/** The bytes of the files the dispute already holds at Stripe. Stripe is reached only when there is one. */
export async function stripeFileBytes(
  reach: () => Stripe | Promise<Stripe>,
  staged: Pick<EvidenceField, "fieldName" | "fieldValue">[],
): Promise<number> {
  const fileFields: readonly string[] = STRIPE_EVIDENCE_FILE_FIELDS;
  const files = staged.filter((field) => fileFields.includes(field.fieldName));
  if (!files.length) return 0;
  const stripe = await reach();
  const sizes = await Promise.all(
    files.map(async (field) => (await stripe.files.retrieve(field.fieldValue)).size),
  );
  return sizes.reduce((a, b) => a + b, 0);
}

/** Stripe's combined size limit covers the files the dispute already holds there as well as these. */
async function assertFilesFit(
  stripe: Stripe,
  files: EvidenceFileUpload[],
  staged: EvidenceField[],
): Promise<void> {
  const held = await stripeFileBytes(() => stripe, staged);
  const total = files.reduce((sum, f) => sum + f.bytes.byteLength, held);
  if (total > DISPUTE_EVIDENCE_MAX_TOTAL_BYTES) {
    throw new Error(
      `The evidence files come to ${(total / 1_000_000).toFixed(1)} MB and Stripe takes ${DISPUTE_EVIDENCE_MAX_TOTAL_BYTES / 1_000_000} MB at most, counting any already in Stripe. Remove or shrink a file and submit again.`,
    );
  }
}

/** docs.stripe.com/api/disputes/update, evidence.uncategorized_text. */
const UNCATEGORIZED_TEXT_MAX = 20_000;

/** The text the dispute holds at Stripe with Foxhound's below it, since the email log and the subscription have no other
 *  field to go in. */
function joinUncategorizedText(
  ours: Stripe.DisputeUpdateParams.Evidence["uncategorized_text"],
  staged: EvidenceField[],
): { uncategorized_text?: string } {
  const theirs = staged.find((field) => field.fieldName === "uncategorized_text")?.fieldValue;
  if (!ours || !theirs || theirs.includes(ours)) return {};
  const joined = `${theirs}\n\n${ours}`;
  if (joined.length > UNCATEGORIZED_TEXT_MAX) {
    throw new Error(
      `The evidence narrative in Stripe and the text Foxhound adds below it come to ${joined.length.toLocaleString("en-US")} characters, and Stripe takes ${UNCATEGORIZED_TEXT_MAX.toLocaleString("en-US")} at most. Shorten the narrative in Stripe and submit again.`,
    );
  }
  return { uncategorized_text: joined };
}

async function uploadEvidenceFilesToStripe(
  stripe: Stripe,
  files: EvidenceFileUpload[],
  staged: EvidenceField[],
): Promise<Record<string, string>> {
  assertOneFilePerKind(files, staged);
  await assertFilesFit(stripe, files, staged);
  const uploaded: Record<string, string> = {};
  for (const [i, file] of files.entries()) {
    try {
      const created = await stripe.files.create(
        {
          purpose: "dispute_evidence",
          file: { data: file.bytes, name: file.name, type: file.contentType },
        },
        { timeout: 60_000 },
      ); // evidence files are larger than the 30 s client default allows
      uploaded[file.kind] = created.id;
    } catch (error) {
      // The file name is the merchant's own and can carry a customer's name, so the log carries its position only.
      console.error("dispute evidence file upload to Stripe failed", { index: i }, error);
      throw new Error(
        `Stripe did not take the file marked "${evidenceKindLabel(file.kind)}": ${errorText(error)}`,
      );
    }
  }
  return uploaded;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Stripe dispute submission failed";
}

/** A 4xx answer is Stripe saying no. A timeout, a dropped connection or a 5xx leaves it unknown. */
function isRefusal(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "number" && status >= 400 && status < 500;
}

/** Whatever the dispute already holds at Stripe stays, with Foxhound's text below any uncategorized_text: it is
 *  read again here, because the merchant's own system may have added to it since the last webhook, and Stripe keeps
 *  every field an update does not name.
 *
 *  `submit: true` sends to the bank at once. A submission happens once, so every file goes with it or nothing does. */
export async function submitDisputeEvidenceWithClient(
  stripe: Stripe,
  ctx: {
    stripeDisputeId: string;
    evidence: Stripe.DisputeUpdateParams.Evidence;
    files?: EvidenceFileUpload[];
  },
): Promise<DisputeSubmissionResult> {
  let evidence: Stripe.DisputeUpdateParams.Evidence;
  try {
    const staged = stagedEvidenceOf(await stripe.disputes.retrieve(ctx.stripeDisputeId));
    const names = new Set(staged.map((field) => field.fieldName));
    evidence = {
      ...Object.fromEntries(Object.entries(ctx.evidence).filter(([name]) => !names.has(name))),
      ...joinUncategorizedText(ctx.evidence.uncategorized_text, staged),
      ...(ctx.files?.length ? await uploadEvidenceFilesToStripe(stripe, ctx.files, staged) : {}),
    } as Stripe.DisputeUpdateParams.Evidence;
  } catch (error) {
    return { ok: false, error: errorText(error), refused: true };
  }
  try {
    await stripe.disputes.update(ctx.stripeDisputeId, {
      evidence,
      submit: true,
      metadata: { [SUBMITTED_BY_KEY]: SUBMITTED_BY },
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorText(error), refused: isRefusal(error) };
  }
}

/** Who sent the evidence Stripe holds for the dispute, or null when none was submitted (evidence_details.submission_count). */
export async function disputeSubmitterAtStripe(
  env: Env,
  ctx: { stripeDisputeId: string; connection: ConnectionCredential },
): Promise<DisputeSubmitter | null> {
  const stripe = await reachConnection(env, ctx.connection);
  const dispute = await stripe.disputes.retrieve(ctx.stripeDisputeId);
  if (!dispute.evidence_details?.submission_count) return null;
  return dispute.metadata?.[SUBMITTED_BY_KEY] === SUBMITTED_BY ? "foxhound" : "elsewhere";
}

export interface DisputeSubmissionContext {
  stripeDisputeId: string;
  connection: ConnectionCredential;
  evidence: Stripe.DisputeUpdateParams.Evidence;
  /** The merchant's evidence files, read from the EVIDENCE bucket. */
  files?: EvidenceFileUpload[];
}

/**
 * Default IO: decrypt the connection token, build the connected client, submit.
 * Never logs the token.
 */
export async function submitDisputeEvidence(
  env: Env,
  ctx: DisputeSubmissionContext,
): Promise<DisputeSubmissionResult> {
  let stripe: Stripe;
  try {
    stripe = await reachConnection(env, ctx.connection);
  } catch (error) {
    return { ok: false, error: errorText(error), refused: true };
  }
  return submitDisputeEvidenceWithClient(stripe, ctx);
}
