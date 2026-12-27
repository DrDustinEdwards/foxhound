import { Icon, iconArrowRight } from "capsomer/react/icons";
import { routerRenderLink, ButtonLink } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import { Pill } from "capsomer/react/status";
import { StatTile } from "capsomer/react/stat-tile";
import "capsomer/button.css";
import "capsomer/panel.css";
import "capsomer/row-list.css";
import "capsomer/stat-tile.css";
import "capsomer/status.css";

import { atRiskSubtext, lastRunPhrase, protectedSubtext } from "~/lib/dashboard/console";
import { recoveryRateBand, recoveryRateClassNameOrNull } from "~/lib/dashboard/recovery-rate";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { formatAmounts } from "~/lib/money/totals";
import type { AttentionRow, ConsoleHero, ConsoleTiles } from "~/lib/dashboard/console.server";

// The console's three parts: the hero row of three platform figures, the four product tiles, then
// the needs-attention rows. Every number arrives computed by app/lib/dashboard/console.server.ts;
// its imports here are type-only, so no server code reaches the client bundle.

/** A hero card: a label, one large figure and a line beneath. */
function HeroCard({
  label,
  value,
  valueClassName,
  sub,
}: {
  label: string;
  value: string;
  valueClassName?: string | null;
  sub: string;
}) {
  return (
    <Panel size="sm" title={label}>
      <p className={`fh-mono fh-display fh-medium cap-num ${valueClassName ?? "fh-text"}`}>
        {value}
      </p>
      <p className="fh-mt-2 fh-small fh-quiet">{sub}</p>
    </Panel>
  );
}

/** Whether any currency's total is above zero. A tone needs only the sign, so
 *  no figure is ever added across currencies. */
const anyAboveZero = (rows: readonly { cents: number }[]) => rows.some((r) => r.cents > 0);

export function ConsoleHeroRow({ hero, currency }: { hero: ConsoleHero; currency: string }) {
  return (
    <div className="fh-console-tiles">
      <HeroCard
        label="Protected This Month"
        value={formatAmounts(hero.protectedThisMonth, { currency, short: true })}
        valueClassName={anyAboveZero(hero.protectedThisMonth) ? "fh-success" : null}
        sub={protectedSubtext(hero.recoveredAllTimeCount)}
      />
      <HeroCard
        label="At Risk Right Now"
        value={formatAmounts(hero.atRisk, { currency, short: true })}
        sub={atRiskSubtext(hero.activeSequenceCount, hero.openDisputeCount)}
      />
      <HeroCard
        label="Platform Health"
        value={hero.recoveryRatePct === null ? "-" : `${hero.recoveryRatePct}%`}
        valueClassName={recoveryRateClassNameOrNull(hero.recoveryRatePct)}
        sub={recoveryRateBand(hero.recoveryRatePct)}
      />
    </div>
  );
}

export function ConsoleTileRow({
  tiles,
  nowMs,
  currency,
}: {
  tiles: ConsoleTiles;
  nowMs: number;
  currency: string;
}) {
  const recovered = anyAboveZero(tiles.recoveredThisMonth);
  const highRisk = anyAboveZero(tiles.highRiskMrr);
  return (
    <ul className="fh-console-products" aria-label="Products">
      <li className="fh-fill">
        {tiles.stripeConnected ? (
          <StatTile
            label="Recovery"
            figure={formatAmounts(tiles.recoveredThisMonth, { currency, short: true })}
            unit="this month"
            tone={recovered ? "ok" : undefined}
            detail={
              tiles.recoveryRatePct === null ? "No failures yet" : `${tiles.recoveryRatePct}% rate`
            }
            href="/recovery/dashboard"
            renderLink={routerRenderLink}
          />
        ) : (
          <StatTile
            label="Recovery"
            figure="Connect Stripe"
            href="/connect"
            renderLink={routerRenderLink}
          />
        )}
      </li>

      {/* Always active: dispute intake is webhook-driven, with no switch to turn on. */}
      <li className="fh-fill">
        <StatTile
          label="Disputes"
          figure={String(tiles.openDisputeCount)}
          unit="open"
          // The open count stays neutral and only the due line is red. A tile tone would color the figure too, so the line carries the color and the tile takes none.
          detail={
            tiles.disputesDueSoonCount > 0 ? (
              <span className="fh-medium fh-error">{tiles.disputesDueSoonCount} due in 48h</span>
            ) : undefined
          }
          href="/disputes/dashboard"
          renderLink={routerRenderLink}
        />
      </li>

      <li className="fh-fill">
        <StatTile
          label="Intelligence"
          figure={formatAmounts(tiles.highRiskMrr, { currency, short: true })}
          unit="MRR at risk"
          tone={highRisk ? "warn" : "ok"}
          detail={
            tiles.highRiskCustomerCount > 0
              ? `${tiles.highRiskCustomerCount} high-risk`
              : "All healthy"
          }
          href="/intelligence/dashboard"
          renderLink={routerRenderLink}
        />
      </li>

      <li className="fh-fill">
        {tiles.lastAuditAt ? (
          <StatTile
            label="Audit"
            figure={formatAmounts(tiles.auditLeaking, { short: true })}
            unit="leaking"
            tone={anyAboveZero(tiles.auditLeaking) ? "crit" : "ok"}
            detail={lastRunPhrase(tiles.lastAuditAt, nowMs)}
            href="/audit/dashboard"
            renderLink={routerRenderLink}
          />
        ) : (
          <StatTile
            label="Audit"
            figure="Run audit"
            href="/audit/dashboard"
            renderLink={routerRenderLink}
          />
        )}
      </li>
    </ul>
  );
}

/** Capsomer marks a critical row with its red edge; the other two tones are told apart by their words. */
const ROW_TONE: Record<AttentionRow["tone"], "crit" | undefined> = {
  urgent: "crit",
  warning: undefined,
  subtle: undefined,
};

export function ConsoleAttentionFeed({
  rows,
  recoveryOff,
}: {
  rows: AttentionRow[];
  recoveryOff: boolean;
}) {
  if (rows.length === 0) {
    return recoveryOff ? null : (
      <p className="fh-small fh-quiet">All clear. The platform is running.</p>
    );
  }
  // The list has no visible heading; its name gives a screen reader one.
  return (
    <ul className="cap-rows" role="list" aria-label="Needs attention">
      {rows.map((row) => (
        <li key={row.key} className="cap-row" data-tone={ROW_TONE[row.tone]}>
          <div className="cap-row-title">
            <span className="fh-text">{row.subject}</span>{" "}
            <span className="fh-soft">{row.detail}</span>
            {row.emphasis ? (
              <>
                {" "}
                <span className={row.tone === "urgent" ? "fh-medium fh-error" : "fh-quiet"}>
                  {row.emphasis}
                </span>
              </>
            ) : null}
            {row.mrrCents && row.mrrCurrency ? (
              <span className="fh-quiet">
                {" "}
                ({formatMoneyShort(row.mrrCents, row.mrrCurrency)}/mo)
              </span>
            ) : null}
          </div>
          <span className="cap-row-meta">
            <Pill variant="secondary">{row.product}</Pill>
          </span>
          {row.href ? (
            <div className="cap-row-actions">
              <ButtonLink to={row.href} label={row.ariaLabel} variant="quiet" size="xs" iconOnly>
                <Icon d={iconArrowRight} className="fh-icon-14 fh-icon-fine" />
              </ButtonLink>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
