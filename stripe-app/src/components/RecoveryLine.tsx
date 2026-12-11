import { Box, Inline, Link } from "@stripe/ui-extension-sdk/ui";

import type {
  PanelDispute,
  PanelRecovery,
  PanelStep,
} from "../../../app/lib/stripe-app/panel-types";
import { FOXHOUND_ORIGIN } from "../lib/foxhound";
import { formatAmount, formatDate, plural } from "./figures";

/** One recovery: what failed and when, where it stands, and the way to it in Foxhound. */
export function RecoveryLine({
  recovery: r,
  locale,
}: {
  recovery: PanelRecovery;
  locale?: string;
}) {
  const amount = formatAmount({ currency: r.currency, cents: r.amountCents }, locale);
  const where =
    r.recoveredCents !== null && r.recoveredAt
      ? `Recovered ${formatAmount({ currency: r.currency, cents: r.recoveredCents }, locale)} on ${formatDate(r.recoveredAt)}`
      : !r.hasCustomerEmail
        ? "No customer email on this payment, so no email can be sent."
        : r.nextStepAt
          ? `${plural(r.stepsSent, "step", "steps")} of ${r.stepsTotal} sent; next on ${formatDate(r.nextStepAt)}`
          : `${plural(r.stepsSent, "step", "steps")} sent`;
  return (
    <Box css={{ stack: "y", rowGap: "xxsmall" }}>
      <Box css={{ font: "bodyEmphasized" }}>
        {amount} failed on {formatDate(r.detectedAt)}: {r.statusLabel}
      </Box>
      <Box css={{ color: "secondary" }}>{r.kindLabel}</Box>
      <Box css={{ color: "secondary" }}>{where}</Box>
      <Link href={`${FOXHOUND_ORIGIN}${r.path}`} target="_blank" external>
        Open in Foxhound
      </Link>
    </Box>
  );
}

/** A recovery's sequence, one line per step in date order: when, what, and how it went. */
export function StepList({ steps }: { steps: PanelStep[] }) {
  if (steps.length === 0) return null;
  return (
    <Box css={{ stack: "y", rowGap: "small" }}>
      <Box css={{ font: "heading" }}>Steps</Box>
      {steps.map((s, i) => (
        <Inline key={`${s.at}-${i}`} css={{ columnGap: "small" }}>
          <Box css={{ color: "secondary" }}>{formatDate(s.at)}</Box>
          <Box>{s.label}</Box>
          <Box css={{ color: "secondary" }}>{s.outcome}</Box>
        </Inline>
      ))}
    </Box>
  );
}

/** One dispute: its amount and reason, where it stands, its deadline, and the way to it in Foxhound. */
export function DisputeLine({ dispute: d, locale }: { dispute: PanelDispute; locale?: string }) {
  const amount = formatAmount({ currency: d.currency, cents: d.amountCents }, locale);
  return (
    <Box css={{ stack: "y", rowGap: "xxsmall" }}>
      <Box css={{ font: "bodyEmphasized" }}>
        {amount} disputed ({d.reason.replaceAll("_", " ")}): {d.stateLabel}
      </Box>
      {d.evidenceDeadline ? (
        <Box css={{ color: "secondary" }}>Evidence due {formatDate(d.evidenceDeadline)}</Box>
      ) : null}
      <Link href={`${FOXHOUND_ORIGIN}${d.path}`} target="_blank" external>
        Open in Foxhound
      </Link>
    </Box>
  );
}

/** One recovery with its steps: what the invoice and payment panels both show. */
export const Recovery = ({ recovery, locale }: { recovery: PanelRecovery; locale?: string }) => (
  <Box css={{ stack: "y", rowGap: "large" }}>
    <RecoveryLine recovery={recovery} locale={locale} />
    <StepList steps={recovery.steps} />
  </Box>
);
