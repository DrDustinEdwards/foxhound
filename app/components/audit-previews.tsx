import { StripePanel } from "~/components/home-parts";
import {
  AUDIT_SAMPLE_FIGURES,
  AUDIT_HISTORY_EXAMPLE,
  AUDIT_SCOPES,
  AUDIT_SUMMARY_EXAMPLE,
} from "~/lib/marketing/audit-copy";

// The previews on /product/audit: the scope card and two hand-written examples (the audit is a one-off diagnostic of the merchant's own Stripe account, and the demo seed carries no audit run to draw from). The copy module says where each example differs and why.

/** Scope card: five bordered cards, two columns from the small breakpoint, each a glyph beside a title and its line. */
export function AuditScopeCard() {
  return (
    <div className="fh-p-5-5">
      <ul className="fh-mk-doc-cards">
        {AUDIT_SCOPES.map((s) => (
          <li key={s.title} className="cap-panel">
            <div className="cap-panel-body">
              <div className="fh-mk-point-wide">
                <span
                  aria-hidden="true"
                  className="fh-mt-1 fh-mono fh-card-title fh-tight fh-brand"
                >
                  {s.icon}
                </span>
                <div>
                  <div className="fh-mb-2 fh-copy fh-medium fh-text">{s.title}</div>
                  <div className="fh-small fh-relaxed fh-soft">{s.desc}</div>
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** AI summary preview: a micro label over the summary, figures in mono. */
function AISummaryPreview() {
  return (
    <div>
      <div className="fh-mb-3 fh-tiny fh-medium fh-quiet fh-caps-wide">AI Summary</div>
      <p className="fh-copy fh-relaxed fh-soft">
        {AUDIT_SUMMARY_EXAMPLE.map((part, i) =>
          typeof part === "string" ? (
            part
          ) : (
            <span key={i} className="fh-mono">
              {part.figure}
            </span>
          ),
        )}
      </p>
    </div>
  );
}

/** Audit history preview: a header strip, then one row per run. */
export function AuditHistoryPreview() {
  return (
    <div className="fh-auditprev-block-4">
      <div className="fh-auditprev-row">
        <span className="fh-tiny fh-medium fh-quiet fh-caps-wide">Audit History</span>
        <span className="fh-mono fh-tiny fh-brand">Monthly auto-run on</span>
      </div>
      <ul className="fh-mk-rules">
        {AUDIT_HISTORY_EXAMPLE.map((run) => (
          <li key={run.date} className="fh-auditprev-item">
            <span className="fh-mono fh-small fh-soft">{run.date}</span>
            <span className="fh-caption fh-quiet">{run.summary}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The audit's picture on a public page: the sample account's figures over its AI summary. */
export function AuditSamplePicture() {
  return (
    <StripePanel title="Foxhound Audit" caption="Sample data">
      <dl className="fh-home-panel-figures fh-audit-sample-figures">
        {AUDIT_SAMPLE_FIGURES.map((f) => (
          <div key={f.label}>
            <dt className="fh-caption fh-soft">{f.label}</dt>
            <dd className="fh-mono fh-title fh-semibold fh-text">{f.figure}</dd>
          </div>
        ))}
      </dl>
      <AISummaryPreview />
    </StripePanel>
  );
}
