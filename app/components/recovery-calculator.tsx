import { useState } from "react";
import { ButtonLink } from "capsomer/react/link";
import { RECOVERY_FEE_BPS, RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { AUDIT_ACCESS_CHIP } from "~/lib/marketing/audit-access";
import { calculatorFigures, fmt } from "~/lib/marketing/calculator-math";
import { STRIPE_RECOVERY_RATE_PERCENT } from "~/lib/marketing/statistics";

import { RangeField } from "capsomer/react/field";

import "capsomer/panel.css";
import "capsomer/button.css";
import "capsomer/field.css";

/** The slider's starting position. An assumption the visitor may change, never a Foxhound result. */
const DEFAULT_ASSUMED_RECOVERY_SHARE = 52;

/** The failure slider's starting position, also an assumption the visitor may change: no verifiable public source for a share of MRR that fails exists. */
const DEFAULT_ASSUMED_FAILURE_SHARE = 8;

const percent = (value: number) => `${value}%`;

// Pure client math on Capsomer's panel and RangeField sliders.
export function RecoveryCalculator() {
  const [mrr, setMrr] = useState(25000);
  // THE RECOVERY SHARE IS THE VISITOR'S ASSUMPTION, NOT FOXHOUND'S CLAIM: Foxhound has no ledger to
  // draw a rate from and refuses to project one, so the only honest control is one the reader sets.
  const [recoveryShare, setRecoveryShare] = useState(DEFAULT_ASSUMED_RECOVERY_SHARE);
  const [failureShare, setFailureShare] = useState(DEFAULT_ASSUMED_FAILURE_SHARE);

  const {
    failedRevenue,
    stripeRecovers,
    remaining,
    foxhoundRecovers,
    foxhoundFee,
    netGain,
    netGainAnnual,
  } = calculatorFigures({
    mrr,
    failureShare,
    recoveryShare,
    stripeRecoveryRatePercent: STRIPE_RECOVERY_RATE_PERCENT,
    recoveryFeeBps: RECOVERY_FEE_BPS,
  });

  return (
    // On a page that does not hydrate, the calculator island (islands/calculator.ts) runs the same math
    // on the same markup; data-calc names each figure it writes.
    <div
      className="fh-calc-block cap-panel"
      data-island="calculator"
      data-props={JSON.stringify({
        stripeRecoveryRatePercent: STRIPE_RECOVERY_RATE_PERCENT,
        recoveryFeeBps: RECOVERY_FEE_BPS,
      })}
    >
      <div className="cap-panel-body">
        <div className="fh-calc-cols">
          <div>
            <Slider
              id="mrr-slider"
              label="Monthly recurring revenue"
              min={1000}
              max={500000}
              step={1000}
              value={mrr}
              onChange={setMrr}
              format={fmt}
              minLabel="$1k"
              maxLabel="$500k"
            />
            <Slider
              id="failure-share-slider"
              label="Failed share of MRR (estimate)"
              min={0}
              max={20}
              step={1}
              value={failureShare}
              onChange={setFailureShare}
              format={percent}
              minLabel="0%"
              maxLabel="20%"
            />
            <Slider
              id="recovery-share-slider"
              label="Foxhound recovers of the rest (estimate)"
              min={0}
              max={100}
              step={1}
              value={recoveryShare}
              onChange={setRecoveryShare}
              format={percent}
              minLabel="0%"
              maxLabel="100%"
            />
          </div>
          <div>
            <div className="cap-stack fh-mb-6" data-gap="4">
              <Row
                name="failedRevenue"
                label="Failed payments per month"
                sub={`${failureShare}% of MRR, the share you set above`}
                value={fmt(failedRevenue)}
              />
              <Row
                name="stripeRecovers"
                label="Stripe's recovery tools recover"
                sub={`${STRIPE_RECOVERY_RATE_PERCENT}% average, stripe.com/billing`}
                value={fmt(stripeRecovers)}
                valueClassName="fh-soft"
              />
              <Row
                name="remaining"
                label="Left after Stripe"
                sub="What Stripe's own retries did not get back"
                value={fmt(remaining)}
                valueClassName="fh-brand"
              />
              <Row
                name="foxhoundRecovers"
                label="Foxhound recovers from that"
                sub="Counted when a Foxhound retry, email click, or card update led to it"
                value={fmt(foxhoundRecovers)}
                valueClassName="fh-success"
              />
              <Row
                name="foxhoundFee"
                label="Foxhound fee"
                sub={`${RECOVERY_FEE_BPS / 100}% of what Foxhound recovers`}
                value={`-${fmt(foxhoundFee)}`}
                valueClassName="fh-soft"
              />
              <div className="fh-calc-row">
                <div>
                  <p className="fh-subhead fh-medium fh-text">Net revenue retained</p>
                  <p className="fh-calc-text fh-mono fh-tiny fh-quiet">
                    Nothing is billed until the recovery has matured for {RECOVERY_MATURITY_DAYS}{" "}
                    days.
                  </p>
                </div>
                <div className="fh-right">
                  <p className="fh-mono fh-title fh-semibold fh-success">
                    <span data-calc="netGainAnnual">{`+${fmt(netGainAnnual)}`}</span>
                    <span className="fh-caption fh-regular fh-quiet">/yr</span>
                  </p>
                  {/* Full strength: at 70% this line and its "/mo" measure under 4.5:1 in both themes (3.02 and 3.29). */}
                  <p className="fh-calc-text fh-mono fh-subhead fh-medium fh-success">
                    <span data-calc="netGain">{`+${fmt(netGain)}`}</span>
                    <span className="fh-tiny fh-regular fh-quiet">/mo</span>
                  </p>
                </div>
              </div>
            </div>

            <p className="fh-mb-6 fh-center fh-mono fh-source fh-quiet">
              The {STRIPE_RECOVERY_RATE_PERCENT}% is Stripe&apos;s figure (stripe.com/billing). The
              other two shares are your estimates, not Foxhound results.
            </p>

            <div className="fh-mk-centered">
              <ButtonLink
                to="/audit"
                className="fh-calc-link fh-semibold"
                variant="primary"
                size="lg"
              >
                Get your actual numbers free
              </ButtonLink>
            </div>
            <p className="fh-mt-4 fh-center fh-mono fh-tiny fh-quiet">
              Free audit &middot; No account required &middot; {AUDIT_ACCESS_CHIP}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One of the calculator's three sliders, with its caption-style label and end labels. */
function Slider({
  label,
  minLabel,
  maxLabel,
  ...range
}: {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  format: (value: number) => string;
  minLabel: string;
  maxLabel: string;
}) {
  return (
    <div className="fh-mb-6">
      <RangeField
        {...range}
        label={<span className="fh-mono fh-tiny fh-quiet fh-caps-wide">{label}</span>}
        minLabel={<span className="fh-mono fh-source fh-quiet">{minLabel}</span>}
        maxLabel={<span className="fh-mono fh-source fh-quiet">{maxLabel}</span>}
        // react-dom sets a client-only style.caretColor on a controlled range input
        // (a Firefox workaround), so hydration would warn about a false mismatch.
        suppressHydrationWarning
      />
    </div>
  );
}

function Row({
  name,
  label,
  sub,
  value,
  valueClassName = "fh-text",
}: {
  /** What the calculator island calls this figure (data-calc). */
  name: string;
  label: string;
  sub: string;
  value: string;
  valueClassName?: string;
}) {
  return (
    <div className="fh-calc-row-2">
      <div>
        <p className="fh-copy fh-text">{label}</p>
        <p className="fh-calc-text fh-mono fh-tiny fh-quiet" data-calc={`${name}-sub`}>
          {sub}
        </p>
      </div>
      <div className={`fh-mono fh-subhead fh-medium ${valueClassName}`} data-calc={name}>
        {value}
      </div>
    </div>
  );
}
