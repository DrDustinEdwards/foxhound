import { Box, Link } from "@stripe/ui-extension-sdk/ui";

import { FOXHOUND_ORIGIN, type PanelDispute, type PanelRecovery } from "../lib/foxhound";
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
      ? `Recovered ${formatAmount({ currency: r.currency, cents: r.recoveredCents }, locale)} on ${formatDate(r.recoveredAt, locale)}`
      : r.nextStepAt
        ? `${plural(r.stepsSent, "step", "steps")} of ${r.stepsTotal} sent; next on ${formatDate(r.nextStepAt, locale)}`
        : `${plural(r.stepsSent, "step", "steps")} sent`;
  return (
    <Box css={{ stack: "y", rowGap: "xxsmall" }}>
      <Box css={{ font: "bodyEmphasized" }}>
        {amount} failed on {formatDate(r.detectedAt, locale)}: {r.statusLabel}
      </Box>
      <Box css={{ color: "secondary" }}>{where}</Box>
      <Link href={`${FOXHOUND_ORIGIN}${r.path}`} target="_blank" external>
        Open in Foxhound
      </Link>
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
        <Box css={{ color: "secondary" }}>
          Evidence due {formatDate(d.evidenceDeadline, locale)}
        </Box>
      ) : null}
      <Link href={`${FOXHOUND_ORIGIN}${d.path}`} target="_blank" external>
        Open in Foxhound
      </Link>
    </Box>
  );
}
