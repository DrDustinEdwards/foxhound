import { Table } from "capsomer/react/table";
import { usePagePending } from "capsomer/react/route-hooks";
import { Link } from "capsomer/react/link";
import { Empty } from "capsomer/react/empty";
import { Panel } from "capsomer/react/panel";

import { Time } from "capsomer/react/time";
import { getDb } from "~/db";
import { countSignupSources, listPlatformUsers } from "~/lib/admin/users.server";
import { membershipWord } from "~/lib/admin/users";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { merchantHref, type AdminHandle } from "~/lib/admin/page";

import type { Route } from "./+types/users";
import { noindexMeta } from "~/lib/seo/noindex";

export const handle: AdminHandle = { page: "Users" };

export const meta = noindexMeta("Users - Foxhound admin");

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const [users, sources] = await Promise.all([listPlatformUsers(db, env), countSignupSources(db)]);
  return { users, sources };
}

const HEADING_ID = "admin-users-heading";
const SOURCES_ID = "admin-sources-heading";
const NO_SOURCE = "Direct or unknown";
// A 24 px target (WCAG 2.2, 2.5.8).
const LINK = "fh-row-link";

// A person may belong to several accounts, so every account shows, pending invites marked.
export default function AdminUsers({ loaderData }: Route.ComponentProps) {
  const { users, sources } = loaderData;
  const pending = usePagePending("/admin/users");

  return (
    <div className="cap-stack" data-gap="6">
      <Panel title="Where Signups Came From" headingId={SOURCES_ID} reading={pending} flush>
        {sources.length === 0 ? (
          <Empty kind="nothing-yet" title="No signups yet." />
        ) : (
          <Table
            caption="Signups by the integration or listing that sent them"
            captionHidden
            labelledBy={SOURCES_ID}
            reflow
          >
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Signed up</th>
                <th scope="col">Connected Stripe</th>
                <th scope="col">Turned on recovery</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.source ?? NO_SOURCE}>
                  <th scope="row" className="fh-regular">
                    {s.source ?? NO_SOURCE}
                  </th>
                  <td data-label="Signed up">{s.signedUp}</td>
                  <td data-label="Connected Stripe">{s.connected}</td>
                  <td data-label="Turned on recovery">{s.recovering}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
      <Panel title="People" headingId={HEADING_ID} reading={pending} count={users.length} flush>
        {users.length === 0 ? (
          <Empty kind="nothing-yet" title="No users yet." />
        ) : (
          <Table
            caption="Everyone who can sign in to Foxhound, one person per row"
            captionHidden
            labelledBy={HEADING_ID}
            reflow
          >
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Accounts</th>
                <th scope="col">Came from</th>
                <th scope="col">Platform role</th>
                <th scope="col">Last sign-in</th>
                <th scope="col">Joined</th>
                <th scope="col">User ID</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <th scope="row" className="fh-regular">
                    <span className="fh-line fh-text">{u.name}</span>
                    <span className="fh-line fh-quiet">{u.email}</span>
                  </th>
                  <td data-label="Accounts">
                    {u.memberships.length === 0 ? (
                      <span className="fh-quiet">No account</span>
                    ) : (
                      <ul className="cap-stack" data-gap="2">
                        {u.memberships.map((m) => (
                          <li key={m.accountId}>
                            <Link to={merchantHref(m.accountId)} className={LINK}>
                              {m.accountName ?? m.accountId}
                            </Link>{" "}
                            <span className="fh-quiet">{membershipWord(m)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td data-label="Came from">
                    {u.cameFrom ?? <span className="fh-quiet">{NO_SOURCE}</span>}
                  </td>
                  <td data-label="Platform role">
                    {u.isAdmin ? "Admin" : <span className="fh-quiet">Merchant</span>}
                  </td>
                  <td data-label="Last sign-in">
                    <Time at={u.lastSignInAt} empty="No sign-in on record" tip />
                  </td>
                  <td data-label="Joined">
                    <Time at={u.createdAt} empty="never" tip />
                  </td>
                  <td data-label="User ID" className="fh-mono fh-tiny fh-break fh-quiet">
                    {u.id}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
