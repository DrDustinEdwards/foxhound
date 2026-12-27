import { formatDate } from "capsomer/behavior/time";
import type { ReactNode } from "react";
import { CopyButton } from "capsomer/react/copy";
import { ButtonLink } from "capsomer/react/link";
import "capsomer/button.css";
import "capsomer/copy.css";

import {
  AuditHealthSection,
  AuditRecoverySection,
  AuditSummary,
  AuditTruncationNote,
} from "~/components/audit/sections";
import { AuditDisputesSection, showDisputesSection } from "~/components/audit/disputes-section";
import { RunAuditButton } from "~/components/audit/run-audit-button";
import { readSavedRunLiveFigures } from "~/lib/audit/live-figures.server";
import { getAuditRun } from "~/lib/audit/persist.server";
import { toStoredAuditRun } from "~/lib/audit/render";
import { accountScope } from "~/lib/auth/context";
import { siteUrl } from "~/lib/seo/jsonld";

import { ConsolePage } from "~/components/console-page";
import type { Route } from "./+types/run";
import { noindexMeta } from "~/lib/seo/noindex";

// /audit/results/:id, a saved run, in the live page's sections.
// PRIVATE: getAuditRun pins the account, so another account's id is a 404.
// EVERY FIGURE IS number OR null, NEVER COALESCED: `?? 0` would render a failed disputes read as no open disputes.

export const meta = noindexMeta("Audit Run - Foxhound");

export async function loader({ context, params }: Route.LoaderArgs) {
  const { env, db, accountId } = accountScope(context);
  const row = await getAuditRun(db, accountId, params.id);
  if (!row) throw new Response("Not Found", { status: 404 });
  // The live figures are extras: a failed read must not stop a saved run opening.
  let live: {
    activeSequences: number | null;
    recoveryRatePct: number | null;
    foxhoundWinRate: number | null;
  } = {
    activeSequences: null,
    recoveryRatePct: null,
    foxhoundWinRate: null,
  };
  try {
    live = await readSavedRunLiveFigures(db, accountId, Date.now());
  } catch (err) {
    console.error(`audit run ${params.id}: live figures could not be read`, err);
  }
  return {
    run: toStoredAuditRun(row),
    url: `${siteUrl(env)}/audit/results/${row.id}`,
    ...live,
  };
}

/** CSS-only scroll reveal, so the page reads whole without scripts. */
function Reveal({ children }: { children: ReactNode[] }) {
  return (
    <>
      {children.map((child, i) => (
        // Fixed in number and order for one render.
        <div key={i} className="cap-reveal">
          {child}
        </div>
      ))}
    </>
  );
}

export default function AuditRunPage({ loaderData }: Route.ComponentProps) {
  const { run, url, activeSequences, recoveryRatePct, foxhoundWinRate } = loaderData;

  const sections: ReactNode[] = [
    run.summary ? <AuditSummary key="summary" summary={run.summary} /> : null,
    <AuditTruncationNote key="truncated" truncatedReads={run.truncatedReads} />,
    <AuditRecoverySection
      key="recovery"
      run={run}
      ctaState="active"
      activeSequences={activeSequences}
    />,
    showDisputesSection(run) ? (
      <AuditDisputesSection
        key="disputes"
        run={run}
        ctaState="active"
        foxhoundWinRate={foxhoundWinRate}
      />
    ) : null,
    <AuditHealthSection key="health" run={run} recoveryRatePct={recoveryRatePct} />,
  ].filter(Boolean);

  return (
    <ConsolePage
      title={`This audit was run on ${formatDate(run.runAt, { style: "medium" }) ?? ""}.`}
      actions={
        <>
          <ButtonLink to="/audit/dashboard" variant="link">
            Back to history
          </ButtonLink>
          <CopyButton text={url}>Copy link</CopyButton>
          <RunAuditButton>Run new audit</RunAuditButton>
        </>
      }
    >
      <Reveal>{sections}</Reveal>
    </ConsolePage>
  );
}
