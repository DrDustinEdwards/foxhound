import { useState, type ReactNode, type TouchEvent } from "react";
import { ButtonLink } from "capsomer/react/link";
import { RECOVERY_FEE_BPS } from "~/lib/constants";
import { calculatorFigures, fmt, onSlider } from "~/lib/marketing/calculator-math";
import { STRIPE_RECOVERY_RATE_PERCENT } from "~/lib/marketing/statistics";

import { RangeField } from "capsomer/react/field";

import "capsomer/button.css";
import "capsomer/field.css";

/** The slider's starting position. An assumption the visitor may change, never a Foxhound result. */
const DEFAULT_ASSUMED_RECOVERY_SHARE = 52;

/** The failure slider's starting position, also an assumption the visitor may change: no verifiable public source for a share of MRR that fails exists. */
const DEFAULT_ASSUMED_FAILURE_SHARE = 8;

const percent = (value: number) => `${value}%`;

// Pure client math on Capsomer's RangeField sliders: the answer, then a bar splitting the failed payments three ways.
export function RecoveryCalculator({ heading }: { heading: ReactNode }) {
  const [mrr, setMrr] = useState(25000);
  // THE RECOVERY SHARE IS THE VISITOR'S ASSUMPTION, NOT FOXHOUND'S CLAIM: Foxhound has no ledger to
  // draw a rate from and refuses to project one, so the only honest control is one the reader sets.
  const [recoveryShare, setRecoveryShare] = useState(DEFAULT_ASSUMED_RECOVERY_SHARE);
  const [failureShare, setFailureShare] = useState(DEFAULT_ASSUMED_FAILURE_SHARE);
  // While a finger is on a slider, the answer stays in view (home-motion.css).
  const [dragging, setDragging] = useState(false);
  const touched = (event: TouchEvent) => setDragging(onSlider(event.nativeEvent.touches));

  const {
    failedRevenue,
    stripeRecovers,
    remaining,
    foxhoundRecovers,
    stillUnpaid,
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
      className="fh-home-how fh-calc"
      data-island="calculator"
      data-dragging={dragging ? "" : undefined}
      onTouchStart={touched}
      onTouchEnd={touched}
      onTouchCancel={touched}
      data-props={JSON.stringify({
        stripeRecoveryRatePercent: STRIPE_RECOVERY_RATE_PERCENT,
        recoveryFeeBps: RECOVERY_FEE_BPS,
      })}
    >
      <div>
        {heading}
        <Slider
          id="mrr-slider"
          label="Your monthly subscription revenue"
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
          label="How much of it fails"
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
          label={
            <span className="fh-calc-long">
              Share of the remaining <span data-calc="remaining">{fmt(remaining)}</span> that
              Foxhound recovers
            </span>
          }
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
        <p className="fh-calc-answer fh-success">
          <span data-calc="netGainAnnual">{fmt(netGainAnnual)}</span> a year
        </p>
        <p className="fh-copy fh-text">
          Foxhound recovers <span data-calc="foxhoundRecovers">{fmt(foxhoundRecovers)}</span> a
          month. You keep <span data-calc="netGain">{fmt(netGain)}</span> a month after the{" "}
          <span data-calc="foxhoundFee">{fmt(foxhoundFee)}</span> fee.
        </p>
        <p className="fh-calc-of fh-label">
          Of <span data-calc="failedRevenue">{fmt(failedRevenue)}</span> in failed payments a month
        </p>
        <div className="fh-calc-bar" aria-hidden="true">
          <span data-calc-part="stripe" style={{ flexGrow: stripeRecovers }} />
          <span data-calc-part="foxhound" style={{ flexGrow: foxhoundRecovers }} />
          <span data-calc-part="unpaid" style={{ flexGrow: stillUnpaid }} />
        </div>
        <dl className="fh-calc-parts">
          <Part part="stripe" name="stripeRecovers" value={fmt(stripeRecovers)}>
            Stripe recovery tools recover ({STRIPE_RECOVERY_RATE_PERCENT}%)
          </Part>
          <Part part="foxhound" name="foxhoundRecovers" value={fmt(foxhoundRecovers)}>
            Foxhound recovers
          </Part>
          <Part part="unpaid" name="stillUnpaid" value={fmt(stillUnpaid)}>
            Stays unpaid
          </Part>
        </dl>
        <p className="fh-calc-note fh-caption fh-soft">
          The {STRIPE_RECOVERY_RATE_PERCENT}% is a Stripe figure (stripe.com/billing). The two
          percentages you set are your own estimates.
        </p>
        <ButtonLink to="/audit" variant="secondary">
          Get your real numbers from a free audit
        </ButtonLink>
      </div>
    </div>
  );
}

/** One of the calculator's three sliders, with its end labels. */
function Slider({
  label,
  minLabel,
  maxLabel,
  ...range
}: {
  id: string;
  label: ReactNode;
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
        label={label}
        minLabel={<span className="fh-caption fh-soft">{minLabel}</span>}
        maxLabel={<span className="fh-caption fh-soft">{maxLabel}</span>}
        // react-dom sets a client-only style.caretColor on a controlled range input
        // (a Firefox workaround), so hydration would warn about a false mismatch.
        suppressHydrationWarning
      />
    </div>
  );
}

/** One part of the bar, named beside its swatch. */
function Part({
  part,
  name,
  value,
  children,
}: {
  part: string;
  /** What the calculator island calls this figure (data-calc). */
  name: string;
  value: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt>
        <span className="fh-calc-swatch" data-calc-part={part} aria-hidden="true" />
        {children}
      </dt>
      <dd data-calc={name}>{value}</dd>
    </div>
  );
}
