import { StripePanel } from "~/components/home-parts";
import {
  AUDIT_SAMPLE_FIGURES,
  AUDIT_HISTORY_EXAMPLE,
  AUDIT_SUMMARY_EXAMPLE,
} from "~/lib/marketing/audit-copy";

// Hand-written examples: the demo seed carries no audit run to draw from. The copy module says where they differ.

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

export function AuditHistoryPreview() {
  return (
    <div className="fh-auditprev-block-4">
      <div className="fh-auditprev-row">
        <span className="fh-tiny fh-medium fh-quiet fh-caps-wide">Sample data</span>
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
