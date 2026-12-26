import type { Db } from "~/db";
import type { DisputeState } from "~/lib/constants";
import { canApproveDispute } from "~/lib/disputes/approval";
import { captureDispute } from "~/lib/disputes/capture-link";
import { evidenceBytes } from "~/lib/disputes/evidence-files.server";
import type { getDisputeDetail } from "~/lib/disputes/queries.server";
import { stripeFileBytes } from "~/lib/disputes/submission";
import { getConnectionCredential } from "~/lib/disputes/queries.server";
import { reachConnection } from "~/lib/stripe/connection-client";
import { logEvent } from "@dustinedwards/site-runtime/log";

type Detail = NonNullable<Awaited<ReturnType<typeof getDisputeDetail>>>;

/** The bytes the dispute's files take of Stripe's limit, Stripe's own among them, as the submission counts them. */
async function bytesUsed(env: Env, db: Db, { dispute, evidence }: Detail): Promise<number> {
  const staged = evidence.filter((e) => e.fromStripe);
  const connection = dispute.stripeConnectionId
    ? await getConnectionCredential(db, dispute.stripeConnectionId)
    : null;
  const [ours, atStripe] = await Promise.all([
    evidenceBytes(env.EVIDENCE, evidence),
    connection ? stripeFileBytes(() => reachConnection(env, connection), staged) : 0,
  ]);
  return ours + atStripe;
}

/** What the dispute page's capture link needs, or null while the extension is not in the store. */
export async function captureOf(env: Env, db: Db, detail: Detail) {
  if (!env.CAPTURE_EXTENSION_ID) return null;
  const open = canApproveDispute(detail.dispute.state as DisputeState) && !detail.approval;
  const used = open
    ? await bytesUsed(env, db, detail).catch((err: unknown) => {
        // The upload and the submission check the size again, so a failed read never takes the page down.
        logEvent(
          "dispute_evidence_size_failed",
          { dispute_id: detail.dispute.id, error: err },
          { level: "error" },
        );
        return 0;
      })
    : 0;
  return {
    extensionId: env.CAPTURE_EXTENSION_ID,
    // A dispute that takes no more evidence has no date left to count to.
    dispute: captureDispute(
      open ? detail.dispute : { ...detail.dispute, evidenceDeadline: null },
      used,
    ),
  };
}
