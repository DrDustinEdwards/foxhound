import { Link } from "capsomer/react/link";
import { Table } from "capsomer/react/table";
import { Time } from "capsomer/react/time";
import type { describeAuditRows } from "~/lib/admin/audit-log.server";

type AuditEntry = Awaited<ReturnType<typeof describeAuditRows>>[number];

/** Audit log rows as a Capsomer table, shared by the audit log and errors pages. */
export function AuditTable({
  entries,
  caption,
  labelledBy,
}: {
  entries: AuditEntry[];
  caption: string;
  labelledBy: string;
}) {
  return (
    <Table caption={caption} captionHidden labelledBy={labelledBy} reflow>
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">Actor</th>
          <th scope="col">Action</th>
          <th scope="col">Target</th>
          <th scope="col">Detail</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(({ id, createdAt, actor, action, target, detail }) => (
          <tr key={id}>
            <td>
              <Time at={createdAt} empty="never" tip />
            </td>
            <td data-label="Actor" className="fh-break">
              {actor}
            </td>
            <td data-label="Action">{action}</td>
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
            <td
              data-label="Detail"
              data-wrap=""
              className={detail === null ? "fh-quiet" : "fh-soft"}
            >
              {detail ?? "None"}
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
