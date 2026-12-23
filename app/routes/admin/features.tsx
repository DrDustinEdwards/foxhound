import { Panel } from "capsomer/react/panel";
import { Table } from "capsomer/react/table";
import "capsomer/table.css";

import { OWN_DOMAIN_SENDING_OPEN } from "~/lib/constants";
import { type AdminHandle } from "~/lib/admin/page";
import { featureSections } from "~/lib/marketing/features-content";
import { readFeatureFacts } from "~/lib/marketing/features-facts.server";
import { noindexMeta } from "~/lib/seo/noindex";

import type { Route } from "./+types/features";

export const handle: AdminHandle = { page: "Features" };

export const meta = noindexMeta("Features - Foxhound admin");

// Built, and waiting on something before customers can use it.
const NOT_OPEN = OWN_DOMAIN_SENDING_OPEN
  ? []
  : [
      {
        name: "Sending from a merchant's own domain",
        needs: "Amazon SES set up and its three secrets",
      },
    ];

export async function loader() {
  return { facts: await readFeatureFacts() };
}

/** Every feature, from the same lists /features draws, with where each one shows. */
export default function AdminFeatures({ loaderData }: Route.ComponentProps) {
  return (
    <div className="cap-stack" data-gap="6">
      {NOT_OPEN.length > 0 ? (
        <Panel title="Built, not open" headingId="features-not-open" count={NOT_OPEN.length}>
          <ul>
            {NOT_OPEN.map((f) => (
              <li key={f.name}>
                {f.name}: needs {f.needs}.
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      {featureSections(loaderData.facts).map((s) => (
        <Panel key={s.id} title={s.title} headingId={`features-${s.id}`} count={s.features.length}>
          <Table caption={s.title} captionHidden labelledBy={`features-${s.id}`} reflow>
            <thead>
              <tr>
                <th scope="col">Feature</th>
                <th scope="col">What it does</th>
                <th scope="col">Shown to</th>
              </tr>
            </thead>
            <tbody>
              {s.features.map((f) => (
                <tr key={f.name}>
                  <td>{f.name}</td>
                  <td data-label="What it does" data-wrap="">
                    {f.description}
                  </td>
                  <td data-label="Shown to">{f.internal ? "Admins only" : "Everyone"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ))}
    </div>
  );
}
