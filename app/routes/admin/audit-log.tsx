import { Table } from "capsomer/react/table";
import { usePagePending } from "capsomer/react/route-hooks";
import { Empty } from "capsomer/react/empty";
import { Panel } from "capsomer/react/panel";
import "capsomer/table.css";

import { Time } from "capsomer/react/time";
import { AuditTargetDetailCells } from "~/components/admin-audit-cells";
import { getDb } from "~/db";
import { describeAuditRows, listAdminAuditLog } from "~/lib/admin/audit-log.server";
import { type AdminHandle } from "~/lib/admin/page";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/audit-log";
import { noindexMeta } from "~/lib/seo/meta";

export const handle: AdminHandle = { page: "Audit log" };

export const meta = noindexMeta("Audit log - Foxhound admin");

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const rows = await listAdminAuditLog(db);
  const entries = await describeAuditRows(db, rows);
  return { entries };
}

const AUDIT_LOG_PATH = "/admin/platform/audit-log";
const HEADING_ID = "admin-audit-log-heading";

export default function AdminAuditLog({ loaderData }: Route.ComponentProps) {
  const { entries } = loaderData;
  const pending = usePagePending(AUDIT_LOG_PATH);

  return (
    <Panel
      title="Operator actions"
      headingId={HEADING_ID}
      reading={pending}
      count={entries.length}
      flush
    >
      {entries.length === 0 ? (
        <Empty kind="nothing-yet" title="No audit log entries yet." />
      ) : (
        <Table caption="The audit log, newest first." captionHidden labelledBy={HEADING_ID} reflow>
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
            {entries.map((e) => (
              <tr key={e.id}>
                <td>
                  <Time at={e.createdAt} empty="never" tip />
                </td>
                <td data-label="Actor" className="fh-break">
                  {e.actor}
                </td>
                <td data-label="Action">{e.action}</td>
                <AuditTargetDetailCells target={e.target} detail={e.detail} />
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}
