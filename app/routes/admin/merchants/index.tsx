import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/confirm-dialog.css";
import "capsomer/field.css";
import "capsomer/message.css";
import "capsomer/tabs.css";
import { data } from "react-router";
import { ConfirmPage } from "capsomer/react/confirm-dialog";
import { MessageProvider } from "capsomer/react/message";
import { PAUSE_REASON_BRAKE, PAUSE_REASON_MANUAL } from "~/lib/admin/brake";
import { loadMerchantsPage } from "~/lib/admin/merchants-page.server";
import {
  CANCEL_CONFIRM_WORD,
  isCancelConfirmValid,
  merchantCancelAction,
  merchantViewPath,
  type ToggleResult,
} from "~/lib/admin/merchants";
import { changedSince, getMerchantActionTarget } from "~/lib/admin/merchants.server";
import {
  setBillingExempt,
  setProcessingPausedIfChanged,
} from "~/lib/admin/merchant-controls.server";
import { cancelMerchant } from "~/lib/admin/merchant-cancel.server";
import { plural } from "@drdustinedwards/site-helpers/text";
import type { AdminHandle } from "~/lib/admin/page";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import type { Route } from "./+types/index";
import { MerchantsList } from "~/components/admin-merchants-parts";
import { noindexMeta } from "~/lib/seo/noindex";
import { readAdminPost } from "~/lib/admin/action.server";

export const handle: AdminHandle = { page: "Merchants" };

const TITLES = {
  all: "Merchants",
  paused: "Paused merchants",
  "billing-exempt": "Billing exempt merchants",
};

export function meta({ loaderData }: Route.MetaArgs) {
  return noindexMeta(`${TITLES[loaderData?.view ?? "all"]} - Foxhound admin`)();
}

// Serves every merchant, and the Paused and Billing exempt lists.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  return loadMerchantsPage(env, request);
}

interface Refused {
  ok: false;
  intent: string;
  error: string;
}
interface Canceled {
  ok: true;
  intent: "cancel";
  accountId: string;
  name: string | null;
  warning?: string;
}
export type ActionData = ToggleResult | Canceled | Refused;

const refuse = (intent: string, error: string, status = 400) =>
  data<ActionData>({ ok: false, intent, error }, { status });

// Every action uses the merchant page's own writers and writes an audit row with the change.
export async function action({ context, request }: Route.ActionArgs) {
  const { env, auth, db, form } = await readAdminPost({ context, request });
  const intent = String(form.get("intent") ?? "");
  const accountId = String(form.get("accountId") ?? "");

  if (intent !== "billing-exempt" && intent !== "processing-paused" && intent !== "cancel") {
    return refuse(intent, "Unknown action. Nothing was changed.");
  }
  const target = await getMerchantActionTarget(db, accountId);
  if (!target) return refuse(intent, "That merchant was not found. Nothing was changed.");

  if (intent === "cancel") {
    if (target.cancelledAt)
      return refuse(intent, `${target.name ?? target.id} is already canceled.`);
    // Checked before the write and audit row. ConfirmPage says "Nothing was changed." itself.
    if (!isCancelConfirmValid(String(form.get("confirm") ?? ""))) {
      return refuse(intent, `Type ${CANCEL_CONFIRM_WORD} to cancel this merchant.`);
    }
    const result = await cancelMerchant(
      env,
      accountId,
      {},
      { actorEmail: auth.email, action: "merchant.cancel" },
    );
    const failed = result.deauthorizeErrors.length;
    return data<ActionData>({
      ok: true,
      intent,
      accountId,
      name: target.name,
      warning:
        failed > 0
          ? `${plural(failed, "Stripe connection", "Stripe connections")} could not be revoked at Stripe and need a revoke by hand or a retry. The merchant is canceled here either way.`
          : undefined,
    });
  }

  const raw = String(form.get("value") ?? "");
  if (raw !== "true" && raw !== "false")
    return refuse(intent, "Unknown value. Nothing was changed.");
  const value = raw === "true";

  // An Undo (undo=1) writes only where the flag still holds what was set, and resumes only a manual pause, never the brake's.
  const undo = form.get("undo") === "1";
  const who = target.name ?? target.id;
  const actions =
    intent === "billing-exempt"
      ? ["merchant.billing_exempt.enable", "merchant.billing_exempt.disable"]
      : ["merchant.processing.pause", "merchant.processing.resume"];
  // The flag holding the same value is not enough: paused, resumed and paused again by someone else reads the same
  // as the first pause. An Undo is for the change it was offered on, so a later change to the flag refuses it.
  if (undo && (await changedSince(db, accountId, actions, Number(form.get("at"))))) {
    return refuse(
      intent,
      `Not undone: ${who} has changed since, so the Undo would not put back what was there. Nothing was changed.`,
      409,
    );
  }
  const wasBrakePause =
    !value && target.processingPaused && target.pauseReason === PAUSE_REASON_BRAKE;
  // Read before the guarded write so a no-op says so in its audit row.
  const current = intent === "billing-exempt" ? target.billingExempt : target.processingPaused;
  const willChange =
    current !== value &&
    !(
      intent === "processing-paused" &&
      undo &&
      !value &&
      target.pauseReason !== PAUSE_REASON_MANUAL
    );
  const audit = {
    actorEmail: auth.email,
    action:
      intent === "billing-exempt"
        ? value
          ? "merchant.billing_exempt.enable"
          : "merchant.billing_exempt.disable"
        : value
          ? "merchant.processing.pause"
          : "merchant.processing.resume",
    metadata: undo
      ? { accountId, undo: true, changed: willChange }
      : { accountId, changed: willChange },
  };
  const changed =
    intent === "billing-exempt"
      ? await setBillingExempt(env, accountId, value, new Date(), audit, {
          undoOfExempt: undo && !value,
        })
      : await setProcessingPausedIfChanged(db, accountId, value, { undoOfPause: undo, audit });

  if (undo && !changed) {
    return refuse(
      intent,
      `Not undone: ${who} has changed since, so the Undo would not put back what was there. Nothing was changed.`,
      409,
    );
  }
  return data<ActionData>({
    ok: true,
    intent,
    accountId,
    name: target.name,
    value,
    changed,
    wasBrakePause: changed && wasBrakePause,
    at: Date.now(),
  });
}

// Cancel revokes the Stripe grant and cannot be undone, so it needs a typed word; the toggles offer Undo. Forms and links only, so the page works without script.

export default function AdminMerchants({ loaderData, actionData }: Route.ComponentProps) {
  const { view, merchants, counts, brakePaused, figures, confirmCancel } = loaderData;

  if (confirmCancel) {
    const who = confirmCancel.name ?? confirmCancel.id;
    const refused =
      actionData && !actionData.ok && actionData.intent === "cancel" ? actionData.error : null;
    return (
      <div className="cap-stack" data-gap="6">
        <ConfirmPage
          action={merchantCancelAction(confirmCancel.id, view)}
          hidden={{ intent: "cancel", accountId: confirmCancel.id }}
          title={`Cancel ${who}?`}
          lead="This cannot be undone."
          body={[
            "Every Stripe connection is disconnected, and its access is revoked at Stripe.",
            "Recovery and dispute processing stop for this merchant.",
            "Fees already earned and not yet billed are still billed.",
          ]}
          action_label="Cancel merchant"
          cancelHref={merchantViewPath(view)}
          cancelLabel="Go back"
          typeToConfirm={CANCEL_CONFIRM_WORD}
          error={refused}
          headingLevel="h2"
        />
      </div>
    );
  }

  return (
    <MessageProvider>
      <MerchantsList
        view={view}
        merchants={merchants}
        counts={counts}
        brakePaused={brakePaused}
        figures={figures}
        actionData={actionData}
      />
    </MessageProvider>
  );
}
