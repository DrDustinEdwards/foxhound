import { formatDate } from "capsomer/behavior/time";
import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { Empty } from "capsomer/react/empty";
import { TextField } from "capsomer/react/field";
import { ButtonLink, routerRenderLink } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import { SettingsLayout } from "capsomer/react/settings-row";
import { Pill } from "capsomer/react/status";
import { Table } from "capsomer/react/table";
import type { ReactNode } from "react";
import { data, useNavigation, useSearchParams } from "react-router";
import "capsomer/banner.css";
import "capsomer/empty.css";
import "capsomer/status.css";
import "capsomer/table.css";

import { NewApiKey } from "~/components/new-api-key";
import { isOwner } from "~/lib/auth";
import { accountPost, accountScope } from "~/lib/auth/context";
import { DemoForm } from "~/lib/demo/use-demo-guard";
import { sendEvent } from "~/lib/integrations/deliver.server";
import { ENDPOINT_ERROR, ENDPOINT_MAX_LENGTH, readEndpoint } from "~/lib/integrations/endpoint";
import { EVENT_LABELS, EVENT_TYPES, isEventType, readEventTypes } from "~/lib/integrations/events";
import { createIntegrationKey, listIntegrationKeys } from "~/lib/integrations/keys.server";
import { disconnectTool, offeredTools } from "~/lib/integrations/oauth.server";
import {
  addWebhook,
  enableIntegration,
  getIntegration,
  listIntegrations,
  openConfig,
  recentDeliveries,
  resendDelivery,
  revokeIntegrationKey,
  setIntegrationEvents,
} from "~/lib/integrations/store.server";
import { noindexMeta } from "~/lib/seo/noindex";
import { API_KEY_LABEL_MAX_LENGTH } from "~/lib/settings/api-key-label";

import type { Route } from "./+types/integrations";

// /settings/integrations, OWNERS ONLY: what is connected here receives customers' names, emails and amounts, and an
// integration key reads them. A signing secret and a key live only on the action's response, shown once.

export const meta = noindexMeta("Integrations - Foxhound");

const OWNER_ONLY = "Only the account owner can manage integrations.";

export async function loader({ context }: Route.LoaderArgs) {
  const { env, auth, db, accountId } = accountScope(context);
  if (!isOwner(auth.membership)) return { owner: false as const };
  const [connected, keys, deliveries] = await Promise.all([
    listIntegrations(db, accountId),
    listIntegrationKeys(db, accountId),
    recentDeliveries(db, accountId),
  ]);
  return { owner: true as const, connected, keys, deliveries, tools: offeredTools(env) };
}

interface ActionResult {
  action: string;
  ok: boolean;
  error?: string;
  /** What happened, for a result with nothing else to show. */
  message?: string;
  /** The signing secret or key, returned once. */
  secret?: string;
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env, auth, db, accountId, form, intent } = await accountPost(context, request, "_action");
  const done = (result: Omit<ActionResult, "action" | "ok"> = {}) =>
    data<ActionResult>({ action: intent, ok: true, ...result });
  const refuse = (status: number, error: string) =>
    data<ActionResult>({ action: intent, ok: false, error }, { status });

  if (!isOwner(auth.membership)) return refuse(403, OWNER_ONLY);
  const id = String(form.get("id") ?? "");

  if (intent === "add_webhook") {
    const url = readEndpoint(form.get("url"));
    if (!url) return refuse(400, ENDPOINT_ERROR);
    const events = readEventTypes(form.getAll("events"));
    if (events.length === 0) return refuse(400, "Choose at least one event.");
    const added = await addWebhook(env, db, { accountId, url, events });
    return added
      ? done({ secret: added.secret })
      : refuse(409, "This account has as many connections as it can. Remove one first.");
  }

  if (intent === "create_key") {
    const label = String(form.get("label") ?? "").trim();
    if (!label || label.length > API_KEY_LABEL_MAX_LENGTH)
      return refuse(400, `Name the key, in ${API_KEY_LABEL_MAX_LENGTH} characters or fewer.`);
    return done({ secret: await createIntegrationKey(db, accountId, label) });
  }

  if (intent === "revoke_key")
    return (await revokeIntegrationKey(db, accountId, id))
      ? done({ message: "Key revoked." })
      : refuse(403, "That key is not on this account.");

  if (intent === "resend") {
    await resendDelivery(db, accountId, id, new Date());
    return done({ message: "It will be sent again within a minute." });
  }

  const tool = await getIntegration(db, accountId, id);
  if (!tool) return refuse(403, "That connection is not on this account.");

  if (intent === "remove") {
    await disconnectTool(env, db, tool);
    return done({ message: "Removed." });
  }
  if (intent === "set_events") {
    // A key's webhook is that tool's own, and a helpdesk is sent nothing.
    if (tool.apiKeyId || tool.events === null)
      return refuse(403, "That connection's events are not chosen here.");
    const events = readEventTypes(form.getAll("events"));
    if (events.length === 0) return refuse(400, "Choose at least one event.");
    await setIntegrationEvents(db, accountId, id, events);
    return done({ message: `${tool.label} is updated.` });
  }
  if (intent === "enable") {
    await enableIntegration(db, accountId, id);
    return done({ message: `${tool.label} is back on.` });
  }
  if (intent === "test") {
    const sent = await sendEvent(tool.kind, await openConfig(env, tool.sealedConfig), {
      id: crypto.randomUUID(),
      type: "test",
      occurredAt: new Date(),
      data: { message: "This is a test from Foxhound." },
    });
    return sent.ok
      ? done({ message: `${tool.label} accepted the test event.` })
      : refuse(200, `${tool.label} did not accept the test event: ${sent.result}.`);
  }
  return refuse(400, "Unknown settings action.");
}

/** What the row above "Add webhook" offers for each tool, and what coming back from it says. */
const TOOL_NAMES = { slack: "Slack", intercom: "Intercom" } as const;
const isToolName = (value: string | null): value is keyof typeof TOOL_NAMES =>
  value !== null && Object.hasOwn(TOOL_NAMES, value);

const OUTCOMES: Record<string, (tool: string) => string> = {
  connected: (tool) => `${tool} is connected.`,
  canceled: (tool) => `${tool} was not connected.`,
  refused: (tool) => `${tool} did not accept the connection. Try again.`,
  expired: () => "That took too long, or was started in another browser. Try again.",
  switched: () => "You changed accounts on the way. Try again.",
  taken: (tool) => `That ${tool} connection belongs to another Foxhound account.`,
  full: () => "This account has as many connections as it can. Remove one first.",
  owner: () => OWNER_ONLY,
};

const KIND_LABELS: Record<string, string> = { webhook: "Webhook", ...TOOL_NAMES };

const eventName = (type: string) => (isEventType(type) ? EVENT_LABELS[type] : type);

const when = (at: Date | null) => formatDate(at, { style: "medium", time: true }) ?? "Never";

/** A button that posts one row's id. */
function RowAction({
  intent,
  id,
  label,
  about,
}: {
  intent: string;
  id: string;
  label: string;
  about: string;
}) {
  const navigation = useNavigation();
  const pending =
    navigation.state !== "idle" &&
    navigation.formData?.get("_action") === intent &&
    navigation.formData.get("id") === id;
  return (
    <DemoForm method="post">
      <input type="hidden" name="_action" value={intent} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" size="xs" pending={pending}>
        {label}
        <span className="cap-sr-only"> {about}</span>
      </Button>
    </DemoForm>
  );
}

function AddForm({
  title,
  intent,
  submit,
  id,
  children,
}: {
  title: string;
  intent: string;
  submit: string;
  /** The connection it changes, for one that is not new. */
  id?: string;
  children: ReactNode;
}) {
  const navigation = useNavigation();
  const pending = navigation.state !== "idle" && navigation.formData?.get("_action") === intent;
  return (
    <Panel title={title}>
      <DemoForm method="post" className="cap-stack" data-gap="5">
        <input type="hidden" name="_action" value={intent} />
        {id ? <input type="hidden" name="id" value={id} /> : null}
        {children}
        <div className="cap-cluster" data-gap="4">
          <Button type="submit" variant="primary" pending={pending}>
            {submit}
          </Button>
          <ButtonLink to="?" variant="quiet">
            Cancel
          </ButtonLink>
        </div>
      </DemoForm>
    </Panel>
  );
}

/** One box for each event, with `chosen` ticked: every one, for a new webhook. */
function EventBoxes({ chosen = EVENT_TYPES }: { chosen?: readonly string[] }) {
  return (
    <fieldset className="cap-field">
      <legend className="cap-field-label">Events</legend>
      <div className="cap-cluster" data-gap="4">
        {EVENT_TYPES.map((type) => (
          <label key={type} className="cap-check">
            <input
              type="checkbox"
              name="events"
              value={type}
              defaultChecked={chosen.includes(type)}
            />{" "}
            {EVENT_LABELS[type]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function WebhookForm({ error }: { error?: string }) {
  return (
    <AddForm title="Add a Webhook" intent="add_webhook" submit="Add webhook">
      <TextField
        announce
        name="url"
        type="url"
        label="Address"
        placeholder="https://example.com/foxhound"
        maxLength={ENDPOINT_MAX_LENGTH}
        autoComplete="off"
        required
        error={error}
      />
      <EventBoxes />
    </AddForm>
  );
}

function KeyForm({ error }: { error?: string }) {
  return (
    <AddForm title="New Integration Key" intent="create_key" submit="Create key">
      <TextField
        announce
        name="label"
        type="text"
        label="Name"
        placeholder="e.g. Zapier"
        maxLength={API_KEY_LABEL_MAX_LENGTH}
        autoComplete="off"
        required
        error={error}
      />
    </AddForm>
  );
}

type Owned = Extract<Route.ComponentProps["loaderData"], { owner: true }>;

/** A table of rows with buttons at the end of each. */
function RowsTable({
  caption,
  columns,
  children,
}: {
  caption: string;
  columns: string[];
  children: ReactNode;
}) {
  return (
    <Table caption={caption} captionHidden reflow>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column} scope="col">
              {column}
            </th>
          ))}
          <th scope="col" data-num>
            Actions
          </th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </Table>
  );
}

function Connected({ rows }: { rows: Owned["connected"] }) {
  if (rows.length === 0) return <Empty kind="nothing-yet" flush title="Nothing connected yet." />;
  return (
    <RowsTable caption="Connections" columns={["Connection", "Sends", "Last delivery"]}>
      {rows.map((row) => (
        <tr key={row.id}>
          <th scope="row">
            {row.label}
            <span className="fh-line fh-soft">{KIND_LABELS[row.kind] ?? row.kind}</span>
            {row.disabledAt ? (
              <Pill variant="secondary">Off</Pill>
            ) : row.failingSince ? (
              <Pill variant="secondary">Failing</Pill>
            ) : null}
          </th>
          <td data-label="Sends">
            {row.events === null
              ? "Nothing"
              : row.events.length === EVENT_TYPES.length
                ? "Every event"
                : row.events.map(eventName).join(", ")}
          </td>
          <td data-label="Last delivery">{row.events === null ? "" : when(row.lastDeliveredAt)}</td>
          <td data-label="Actions" data-num>
            <div className="cap-cluster" data-gap="2">
              {row.disabledAt ? (
                <RowAction intent="enable" id={row.id} label="Turn on" about={row.label} />
              ) : row.events !== null ? (
                <RowAction intent="test" id={row.id} label="Send test" about={row.label} />
              ) : null}
              {row.events !== null && !row.apiKeyId ? (
                <ButtonLink to={`?edit=${row.id}`} size="xs">
                  Events<span className="cap-sr-only"> {row.label}</span>
                </ButtonLink>
              ) : null}
              <RowAction intent="remove" id={row.id} label="Remove" about={row.label} />
            </div>
          </td>
        </tr>
      ))}
    </RowsTable>
  );
}

function Keys({ rows }: { rows: Owned["keys"] }) {
  return (
    <RowsTable caption="Integration keys" columns={["Name", "Created", "Last used"]}>
      {rows.map((key) => (
        <tr key={key.id}>
          <th scope="row">{key.label}</th>
          <td data-label="Created">{formatDate(key.createdAt, { style: "medium" })}</td>
          <td data-label="Last used">
            {formatDate(key.lastUsedAt, { style: "medium" }) ?? "Never"}
          </td>
          <td data-label="Actions" data-num>
            <RowAction intent="revoke_key" id={key.id} label="Revoke" about={key.label ?? ""} />
          </td>
        </tr>
      ))}
    </RowsTable>
  );
}

function deliveryStatus(row: Owned["deliveries"][number]): string {
  if (row.deliveredAt) return "Delivered";
  const why = row.lastResult ?? "";
  return row.nextAttemptAt
    ? `Failed (${why}), next try ${when(row.nextAttemptAt)}`
    : `Failed (${why})`;
}

function Deliveries({ rows }: { rows: Owned["deliveries"] }) {
  return (
    <RowsTable caption="Recent deliveries" columns={["Time", "Event", "Connection", "Result"]}>
      {rows.map((row) => (
        <tr key={row.id}>
          <th scope="row">{when(row.occurredAt)}</th>
          <td data-label="Event">{eventName(row.type)}</td>
          <td data-label="Connection">{row.label}</td>
          <td data-label="Result">{deliveryStatus(row)}</td>
          <td data-label="Actions" data-num>
            <RowAction intent="resend" id={row.id} label="Resend" about={eventName(row.type)} />
          </td>
        </tr>
      ))}
    </RowsTable>
  );
}

export default function IntegrationSettings({ loaderData, actionData }: Route.ComponentProps) {
  const [query] = useSearchParams();
  const adding = query.get("new");
  const cameFrom = query.get("tool");
  const outcome = query.get("outcome") ?? "";
  if (!loaderData.owner) {
    return (
      <SettingsLayout renderLink={routerRenderLink} title="Integrations">
        <Panel>
          <p className="fh-small fh-soft">{OWNER_ONLY}</p>
        </Panel>
      </SettingsLayout>
    );
  }
  const { connected, keys, deliveries, tools } = loaderData;
  const editing = connected.find((row) => row.id === query.get("edit"));
  const result = actionData as ActionResult | undefined;
  const errorOf = (intent: string) => (result?.action === intent ? result.error : undefined);
  const inForm = result?.action === "add_webhook" || result?.action === "create_key";

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Integrations">
      {result?.error && !inForm ? <Alert tone="crit">{result.error}</Alert> : null}
      {result?.message ? <Alert tone="ok">{result.message}</Alert> : null}
      {!result && isToolName(cameFrom) && Object.hasOwn(OUTCOMES, outcome) ? (
        <Alert tone={outcome === "connected" ? "ok" : "crit"}>
          {OUTCOMES[outcome]!(TOOL_NAMES[cameFrom])}
        </Alert>
      ) : null}
      {result?.secret ? (
        result.action === "add_webhook" ? (
          <NewApiKey rawKey={result.secret} title="Your Signing Secret" noun="secret" />
        ) : (
          <NewApiKey rawKey={result.secret} title="Your New Integration Key" />
        )
      ) : adding === "webhook" ? (
        <WebhookForm error={errorOf("add_webhook")} />
      ) : adding === "key" ? (
        <KeyForm error={errorOf("create_key")} />
      ) : editing && !result?.ok ? (
        <AddForm
          key={editing.id}
          title={`Events for ${editing.label}`}
          intent="set_events"
          submit="Save"
          id={editing.id}
        >
          <EventBoxes chosen={editing.events ?? []} />
        </AddForm>
      ) : null}

      <Panel title="Connections">
        <div className="fh-keys-head">
          <p className="fh-small fh-soft">
            Foxhound tells these when a payment fails or is recovered, a dispute changes, or a card
            is about to expire.
          </p>
          <div className="cap-cluster" data-gap="2">
            {tools.map((tool) => (
              // A whole page load: the address redirects to the tool's own site.
              <ButtonLink key={tool} to={`/settings/integrations/${tool}`} reloadDocument>
                {tool === "slack" ? "Add to Slack" : `Connect ${TOOL_NAMES[tool]}`}
              </ButtonLink>
            ))}
            <ButtonLink to="?new=webhook">Add webhook</ButtonLink>
          </div>
        </div>
        <Connected rows={connected} />
      </Panel>

      <Panel title="Integration Keys">
        <div className="fh-keys-head">
          <p className="fh-small fh-soft">
            For Zapier and your own code. A key reads payments, disputes, and customer emails. It
            cannot change anything but its own webhooks.
          </p>
          <ButtonLink to="?new=key">Create key</ButtonLink>
        </div>
        {keys.length > 0 ? <Keys rows={keys} /> : null}
      </Panel>

      {deliveries.length > 0 ? (
        <Panel title="Recent Deliveries">
          <Deliveries rows={deliveries} />
        </Panel>
      ) : null}
    </SettingsLayout>
  );
}
