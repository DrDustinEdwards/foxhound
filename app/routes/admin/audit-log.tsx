import { usePagePending } from "capsomer/react/route-hooks";
import { Empty } from "capsomer/react/empty";
import { Panel } from "capsomer/react/panel";
import "capsomer/table.css";

import { AuditTable } from "~/components/admin-audit-table";
import { getDb } from "~/db";
import { describeAuditRows, listAdminAuditLog } from "~/lib/admin/audit-log.server";
import { AUDIT_LOG_PATH, type AdminHandle } from "~/lib/admin/page";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/audit-log";
import { noindexMeta } from "~/lib/seo/noindex";

export const handle: AdminHandle = { page: "Audit log" };

export const meta = noindexMeta("Audit log - Foxhound admin");

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const rows = await listAdminAuditLog(db);
  const entries = await describeAuditRows(db, rows);
  return { entries };
}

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
        <AuditTable
          entries={entries}
          caption="The audit log, newest first."
          labelledBy={HEADING_ID}
        />
      )}
    </Panel>
  );
}
