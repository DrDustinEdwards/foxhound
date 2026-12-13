import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { useNavigation } from "react-router";
import "capsomer/banner.css";
import "capsomer/button.css";

import { DemoForm } from "~/lib/demo/use-demo-guard";

// The signed-in "Run audit" button: it posts to /audit/dashboard, whose action runs the audit on the account's own
// Stripe connection (app/lib/audit/run-now.server.ts) and opens the saved run. It never links to the audit connect page, the
// anonymous visitor's Stripe Connect consent page.

/** The form's intent, read by the /audit/dashboard action. */
export const RUN_AUDIT_INTENT = "run_audit";

export function RunAuditButton({ children }: { children: string }) {
  const navigation = useNavigation();
  const running =
    navigation.state !== "idle" && navigation.formData?.get("intent") === RUN_AUDIT_INTENT;
  return (
    <DemoForm method="post" action="/audit/dashboard">
      <input type="hidden" name="intent" value={RUN_AUDIT_INTENT} />
      <Button type="submit" variant="primary" pending={running}>
        {running ? "Running audit..." : children}
      </Button>
    </DemoForm>
  );
}

const RUN_FAILURE_MESSAGES: Record<string, string> = {
  rate_limited: "Too many audits from this network in the last hour. Please try again later.",
  failed: "The audit could not read your Stripe account. Please try again.",
};

/** The Run audit failure, when the page's action answered one (its `run` field); nothing otherwise. */
export function RunAuditAlert({ actionData }: { actionData: unknown }) {
  const run =
    actionData && typeof actionData === "object" && "run" in actionData
      ? String(actionData.run)
      : null;
  if (!run) return null;
  return (
    <div className="fh-mb-5-5">
      <Alert tone="crit">{RUN_FAILURE_MESSAGES[run] ?? RUN_FAILURE_MESSAGES.failed}</Alert>
    </div>
  );
}
