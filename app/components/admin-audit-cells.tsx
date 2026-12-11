import { Link } from "capsomer/react/link";
import type { AuditTarget } from "~/lib/admin/audit-describe";

/** The Target and Detail cells of an audit log row, shared by the audit log and errors pages. */
export function AuditTargetDetailCells({
  target,
  detail,
}: {
  target: AuditTarget | null;
  detail: string | null;
}) {
  return (
    <>
      <td data-label="Target" data-wrap="">
        {target === null ? (
          <span className="fh-quiet">None</span>
        ) : target.href ? (
          // A link in a table cell is given a 24 px target (WCAG 2.2, 2.5.8).
          <Link to={target.href} className="fh-row-link">
            {target.label}
          </Link>
        ) : (
          <span className="fh-break">{target.label}</span>
        )}
      </td>
      <td data-label="Detail" data-wrap="" className={detail === null ? "fh-quiet" : "fh-soft"}>
        {detail ?? "None"}
      </td>
    </>
  );
}
