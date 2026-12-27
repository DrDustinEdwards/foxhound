import { FEATURE_FILTERS, type FeatureFilterValue } from "~/lib/marketing/features-content";

// Capsomer's chip markup, not its FilterChips wrapper, which is multi-select: exactly one is active here.
export function FeatureFilter({
  active,
  onChange,
  shownCount,
  totalCount,
}: {
  active: FeatureFilterValue;
  onChange: (value: FeatureFilterValue) => void;
  shownCount: number;
  totalCount: number;
}) {
  return (
    // The margin sits on a wrapper so the Capsomer group carries no Foxhound class.
    <div className="fh-mb-7-5">
      <div
        className="fh-mk-chips cap-chips"
        data-variant="solid"
        role="group"
        aria-label="Filter features by product"
      >
        {FEATURE_FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className="cap-chip"
            aria-pressed={active === f}
            data-value={f}
            onClick={() => onChange(f)}
          >
            {f}
          </button>
        ))}
        <span className="cap-sr-only" role="status">
          {active === "All"
            ? `Showing all ${totalCount} features`
            : `Showing ${shownCount} of ${totalCount} features: ${active}`}
        </span>
      </div>
    </div>
  );
}
