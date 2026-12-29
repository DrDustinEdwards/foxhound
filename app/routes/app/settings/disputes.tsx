import { useId } from "react";
import { data, useNavigation } from "react-router";
import { SaveBar } from "capsomer/react/save-bar";
import { Pill } from "capsomer/react/status";

import { DemoForm } from "~/lib/demo/use-demo-guard";
import { SettingsLayout, SwitchRow } from "capsomer/react/settings-row";
import { routerRenderLink } from "capsomer/react/link";
import { isOwner } from "~/lib/auth";
import { accountPost, accountScope } from "~/lib/auth/context";
import { readDisputeSettings } from "~/lib/disputes/queries.server";
import { applyDisputeSettings, applyDisputesEnabled } from "~/lib/settings/apply.server";
import { DISPUTE_PRODUCT_DESCRIPTION_MAX_LENGTH } from "~/lib/settings/dispute-description";
import { SAVE_FAILED } from "~/lib/settings/save-failed";

import type { Route } from "./+types/disputes";
import { noindexMeta } from "~/lib/seo/noindex";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// /settings/disputes. ONLY SETTINGS WITH A READER. Auto-submit (off by default) makes the disputes cron submit 24 hours before the deadline (app/lib/cron/dispute-auto-submit.ts); turning it on is the merchant's standing approval, stored with who and when, and each automatic submission's approval row names them.
// The disputes on/off switch (accounts.disputes_enabled, default on) saves at once. While off, the charge.dispute.created webhook and the manual import create no dispute.

export const meta = noindexMeta("Dispute Settings - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);
  const settings = await readDisputeSettings(db, accountId);
  return { ...settings, isOwner: isOwner(auth.membership) };
}

type ActionResult = { ok: true; toggled?: true } | { ok: false; error?: string };

export async function action({ request, context }: Route.ActionArgs) {
  const { auth, db, accountId, form } = await accountPost(context, request);
  if (form.get("_action") === "toggle_disputes") {
    const enabled = form.get("enabled") === "true";
    try {
      await applyDisputesEnabled(db, accountId, {
        enabled,
      });
    } catch (err) {
      console.error("disputes switch write failed:", scrubText(errorMessage(err)));
      return data<ActionResult>(
        {
          ok: false,
          error: `Could not ${enabled ? "enable" : "disable"} Disputes.`,
        },
        { status: 500 },
      );
    }
    // No "Saved" for the switch: it shows only its new state.
    return data<ActionResult>({ ok: true, toggled: true });
  }
  const autoSubmit = form.get("dispute_auto_submit") === "on";
  // Auto-submit sends responses to Stripe with nobody pressing Approve, so only the owner changes it. A member may still save the other fields, and a member's save never writes it.
  const owner = isOwner(auth.membership);
  if (!owner) {
    const current = await readDisputeSettings(db, accountId);
    if (current.autoSubmit !== autoSubmit) {
      return data<ActionResult>(
        { ok: false, error: "Only the account owner can do this." },
        { status: 403 },
      );
    }
  }
  try {
    const result = await applyDisputeSettings(
      db,
      accountId,
      {
        productDescription: form.get("dispute_product_description"),
        // An unchecked checkbox posts nothing: absent is OFF.
        shipsPhysical: form.get("dispute_ships_physical") === "on",
        autoSubmit: owner ? autoSubmit : undefined,
      },
      // Turning auto-submit on is this user's standing approval.
      { userId: auth.userId, email: auth.email, now: new Date() },
    );
    if (!result.ok) return data<ActionResult>({ ok: false, error: result.error }, { status: 400 });
  } catch (err) {
    console.error("dispute settings write failed:", scrubText(errorMessage(err)));
    return data<ActionResult>({ ok: false }, { status: 500 });
  }
  return data<ActionResult>({ ok: true });
}

export default function DisputeSettings({ loaderData, actionData }: Route.ComponentProps) {
  const navigation = useNavigation();
  const toggling =
    navigation.state !== "idle" && navigation.formData?.get("_action") === "toggle_disputes";
  const saving = navigation.state === "submitting" && !toggling;
  const result = actionData;
  const { enabled } = loaderData;
  const id = useId();
  const descriptionHelpId = `${id}-description-help`;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Disputes">
      <DemoForm method="post" id={`${id}-toggle`}>
        <input type="hidden" name="_action" value="toggle_disputes" />
        <input type="hidden" name="enabled" value={enabled ? "false" : "true"} />
      </DemoForm>

      <DemoForm method="post">
        <section className="cap-panel">
          <div className="cap-panel-body">
            <SwitchRow
              form={`${id}-toggle`}
              submitOnChange
              label={
                <span className="fh-toggle-label fh-inline-row">
                  Disputes
                  {enabled ? <Pill tone="ok">Active</Pill> : null}
                </span>
              }
              checked={enabled}
              busy={toggling}
            />

            {enabled ? (
              <>
                {/* For a member, the hidden field posts the stored value, so saving other fields leaves auto-submit as it is. */}
                {loaderData.isOwner ? null : loaderData.autoSubmit ? (
                  <input type="hidden" name="dispute_auto_submit" value="on" />
                ) : null}
                <SwitchRow
                  name={loaderData.isOwner ? "dispute_auto_submit" : undefined}
                  label="Auto-submit disputes 24 hours before the deadline if you have not acted"
                  defaultChecked={loaderData.autoSubmit}
                  disabledReason={
                    loaderData.isOwner ? undefined : "Only the account owner can change this."
                  }
                />

                <div className="fh-dispute-setting">
                  <label htmlFor={`${id}-description`} className="fh-mb-1 fh-line fh-small fh-text">
                    Product description
                  </label>
                  <p id={descriptionHelpId} className="fh-mb-3 fh-tiny fh-quiet">
                    Used in all dispute responses.
                  </p>
                  <textarea
                    id={`${id}-description`}
                    name="dispute_product_description"
                    className="cap-input"
                    rows={3}
                    maxLength={DISPUTE_PRODUCT_DESCRIPTION_MAX_LENGTH}
                    defaultValue={loaderData.productDescription}
                    placeholder="e.g. Monthly SaaS subscription for project management software"
                    aria-describedby={descriptionHelpId}
                  />
                </div>

                <SwitchRow
                  name="dispute_ships_physical"
                  label="Ships physical goods"
                  defaultChecked={loaderData.shipsPhysical}
                />
              </>
            ) : null}
          </div>
        </section>

        <SaveBar
          pending={saving}
          saved={result?.ok === true && !result.toggled}
          error={result?.ok === false ? (result.error ?? SAVE_FAILED) : null}
          disabledReason={enabled ? undefined : "Enable Disputes above to save these settings."}
        />
      </DemoForm>
    </SettingsLayout>
  );
}
