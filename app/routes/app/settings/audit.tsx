import { useId, useState } from "react";
import { data, useNavigation } from "react-router";
import { SaveBar } from "capsomer/react/save-bar";
import { Segmented } from "capsomer/react/segmented";
import { Switch } from "capsomer/react/switch";
import "capsomer/segmented.css";

import { DemoForm } from "~/lib/demo/use-demo-guard";
import { SettingsLayout } from "capsomer/react/settings-row";
import { routerRenderLink } from "capsomer/react/link";
import { accountScope } from "~/lib/auth/context";
import { applyAuditSettings } from "~/lib/settings/apply.server";
import { LOOKBACK_OPTIONS } from "~/lib/settings/audit-settings";
import { readAccountAuditSettings } from "~/lib/settings/audit-settings.server";

import type { Route } from "./+types/audit";
import { noindexMeta } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// /settings/audit: the lookback period, which the monthly audit and the signed-in results page read, and the monthly
// digest. The digest description does not say "written by AI": without a model key it serves the fallback paragraph.

export const meta = noindexMeta("Audit settings - Foxhound");

export async function loader({ context }: Route.LoaderArgs) {
  const {
    auth: { membership },
    db,
  } = accountScope(context);

  return readAccountAuditSettings(db, membership.accountId);
}

export async function action({ request, context }: Route.ActionArgs) {
  const {
    auth: { membership },
    db,
  } = accountScope(context);
  const form = await readForm(request, BODY_MAX_BYTES);

  // The same write the MCP `set_audit_settings` tool makes. A failed write throws; its message is logged through scrubText (a Drizzle failure repeats its bound parameters).
  try {
    const result = await applyAuditSettings(db, membership.accountId, {
      lookbackDays: form.get("audit_lookback_days"),
      autoRun: form.get("audit_auto_run"),
    });
    if (!result.ok) return data({ ok: false as const }, { status: 400 });
    return data({ ok: true as const, ...result.state });
  } catch (err) {
    console.error("audit settings write failed:", scrubText(errorMessage(err)));
    return data({ ok: false as const }, { status: 500 });
  }
}

export default function AuditSettings({ loaderData, actionData }: Route.ComponentProps) {
  const [lookbackDays, setLookbackDays] = useState<string>(String(loaderData.lookbackDays));
  const [autoRun, setAutoRun] = useState<boolean>(loaderData.autoRun);
  const busy = useNavigation().state !== "idle";
  const digestHelp = useId();
  const saved = actionData?.ok === true;
  const failed = actionData?.ok === false;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Audit">
      <DemoForm method="post">
        <div className="fh-mb-5">
          <div className="cap-panel">
            <div className="cap-panel-body">
              <div className="fh-shrink">
                <div className="fh-mb-1 fh-small fh-text" aria-hidden="true">
                  Lookback period
                </div>
                <Segmented
                  legend={<span className="cap-sr-only">Lookback period</span>}
                  name="audit_lookback_days"
                  value={lookbackDays}
                  onChange={setLookbackDays}
                  options={LOOKBACK_OPTIONS.map((n) => ({
                    value: String(n),
                    label: `${n} days`,
                  }))}
                />
              </div>

              <div className="fh-audit-switch">
                <div className="fh-pr-5">
                  <div className="fh-mb-1 fh-small fh-text" aria-hidden="true">
                    Monthly audit digest
                  </div>
                  <p id={digestHelp} className="fh-tiny fh-quiet">
                    Monthly, on the 1st. No extra charge.
                  </p>
                </div>
                {/* Unchecked posts nothing, which the action reads as off, so
                    the form works with no script as well. */}
                <Switch
                  label={<span className="cap-sr-only">Monthly audit digest</span>}
                  name="audit_auto_run"
                  value="true"
                  checked={autoRun}
                  onCheckedChange={setAutoRun}
                  aria-describedby={digestHelp}
                />
              </div>
            </div>
          </div>
        </div>

        <SaveBar
          pending={busy}
          saved={saved}
          error={failed ? "Failed to save. Please try again." : null}
        />
      </DemoForm>
    </SettingsLayout>
  );
}
