import { timedFetch } from "@dustinedwards/site-runtime/http";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, eq, like } from "drizzle-orm";

import { integrations, type Db } from "~/db";
import { countRows } from "~/db/scope";
import { encryptToken } from "~/lib/stripe/encryption";

import { sendEvent } from "./deliver.server";
import { EVENT_TYPES, type EventType } from "./events";
import { LISTED } from "./listed";
import {
  addIntegration,
  findByExternalId,
  getIntegration,
  openConfig,
  removeIntegration,
  type Integration,
  type IntegrationConfig,
} from "./store.server";

// The tools connected by approving Foxhound in them, with OAuth's code exchange: Settings, Integrations sends the owner
// to the tool, and the tool sends them back with a code.

const OAUTH_TOOLS = ["slack", "intercom"] as const;
export type OAuthTool = (typeof OAUTH_TOOLS)[number];

export const isOAuthTool = (value: unknown): value is OAuthTool =>
  OAUTH_TOOLS.includes(value as OAuthTool);

/** What the other side granted. */
interface Granted {
  externalId: string;
  label: string;
  config: IntegrationConfig;
}

interface Provider {
  credentials(env: Env): { id?: string; secret?: string };
  authorizeUrl: string;
  scope?: string;
  /** What it is told from the start, or null for a tool that only asks. */
  events: EventType[] | null;
  /** The code for what it grants, or null when the tool refuses it. */
  exchange(form: Record<string, string>): Promise<Granted | null>;
  /** Uninstalls Foxhound on the other side (POST, with the token). */
  revokeUrl: string;
}

const post = (url: string, form: Record<string, string>) =>
  timedFetch(url, { method: "POST", body: new URLSearchParams(form) });

/** Whose token this is, or null once it is revoked. The token does not say which region its workspace is in, and each
 *  region answers only for its own. */
async function intercomWorkspace(token: string) {
  for (const host of ["api.intercom.io", "api.eu.intercom.io", "api.au.intercom.io"]) {
    const response = await timedFetch(`https://${host}/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (response.status >= 500) throw new Error(`Intercom answered ${response.status}`);
    const { app } = response.ok
      ? ((await response.json()) as { app?: { id_code?: string; name?: string } })
      : {};
    if (app?.id_code) return { externalId: app.id_code, label: app.name || app.id_code };
  }
  return null;
}

const PROVIDERS: Record<OAuthTool, Provider> = {
  // https://docs.slack.dev/authentication/installing-with-oauth
  slack: {
    // Without the signing secret its command could not be answered, so the tool is not offered.
    credentials: (env) => ({
      id: env.SLACK_SIGNING_SECRET ? env.SLACK_CLIENT_ID : undefined,
      secret: env.SLACK_CLIENT_SECRET,
    }),
    authorizeUrl: "https://slack.com/oauth/v2/authorize",
    revokeUrl: "https://slack.com/api/auth.revoke",
    scope: "incoming-webhook,commands",
    // Every recovery email would be a message, so those are left for the owner to turn on.
    events: EVENT_TYPES.filter((type) => type !== "payment.email_sent"),
    async exchange(form) {
      const response = await post("https://slack.com/api/oauth.v2.access", form);
      const granted = (await response.json()) as {
        ok?: boolean;
        access_token?: string;
        team?: { id?: string; name?: string } | null;
        incoming_webhook?: { channel?: string; channel_id?: string; url?: string };
      };
      const { access_token: token, team, incoming_webhook: hook } = granted;
      if (!granted.ok || !token || !team?.id || !hook?.channel_id || !hook.url) return null;
      return {
        externalId: slackChannel(team.id, hook.channel_id),
        label: [hook.channel, team.name].filter(Boolean).join(" in "),
        config: { url: hook.url, token },
      };
    },
  },
  // https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth
  intercom: {
    credentials: (env) => ({ id: env.INTERCOM_CLIENT_ID, secret: env.INTERCOM_CLIENT_SECRET }),
    authorizeUrl: "https://app.intercom.com/oauth",
    revokeUrl: "https://api.intercom.io/auth/uninstall",
    events: null,
    async exchange({ code, client_id, client_secret }) {
      const response = await post("https://api.intercom.io/auth/eagle/token", {
        code: code!,
        client_id: client_id!,
        client_secret: client_secret!,
      });
      if (!response.ok) return null;
      const { token } = (await response.json()) as { token?: string };
      if (!token) return null;
      const workspace = await intercomWorkspace(token);
      return workspace && { ...workspace, config: { token } };
    },
  },
};

/** One Slack channel's external id. */
export const slackChannel = (team: string, channel: string) => `${team}:${channel}`;

const toolCallback = (origin: string, tool: OAuthTool) =>
  `${origin}/settings/integrations/${tool}/callback`;

/** Whether this deployment holds the tool's own secrets. */
export function canConnect(env: Env, tool: OAuthTool): boolean {
  const { id, secret } = PROVIDERS[tool].credentials(env);
  return Boolean(id && secret);
}

/** The tools Settings, Integrations has a button for. */
export const offeredTools = (env: Env) =>
  OAUTH_TOOLS.filter((tool) => LISTED[tool] && canConnect(env, tool));

export function authorizeAddress(env: Env, tool: OAuthTool, origin: string, state: string): string {
  const { authorizeUrl, credentials, scope } = PROVIDERS[tool];
  const url = new URL(authorizeUrl);
  url.searchParams.set("client_id", credentials(env).id ?? "");
  if (scope) url.searchParams.set("scope", scope);
  url.searchParams.set("redirect_uri", toolCallback(origin, tool));
  url.searchParams.set("state", state);
  return url.href;
}

/** connected, or why not: the tool refused the code, it speaks for another Foxhound account, or this one is full. */
export type ConnectOutcome = "connected" | "refused" | "taken" | "full";

/** Finishes the connection. Approving the same channel or workspace again renews it, with the events it had. */
export async function connectTool(
  env: Env,
  db: Db,
  input: { accountId: string; tool: OAuthTool; origin: string; code: string },
): Promise<ConnectOutcome> {
  const { accountId, tool, origin, code } = input;
  const provider = PROVIDERS[tool];
  const { id, secret } = provider.credentials(env);
  const granted = await provider.exchange({
    code,
    client_id: id ?? "",
    client_secret: secret ?? "",
    redirect_uri: toolCallback(origin, tool),
  });
  if (!granted) return "refused";
  const { externalId, label, config } = granted;
  const [known] = await db
    .select({ id: integrations.id, accountId: integrations.accountId })
    .from(integrations)
    .where(and(eq(integrations.kind, tool), eq(integrations.externalId, externalId)))
    .limit(1);
  if (known && known.accountId !== accountId) return "taken";
  if (known) {
    await db
      .update(integrations)
      .set({
        label,
        sealedConfig: await encryptToken(env, JSON.stringify(config)),
        disabledAt: null,
        failingSince: null,
      })
      .where(and(eq(integrations.id, known.id), eq(integrations.accountId, accountId)));
  } else {
    const { events } = provider;
    const added = await addIntegration(env, db, { accountId, kind: tool, events, ...granted });
    if (added === null) return "full";
  }
  // The channel hears that it is connected.
  if (provider.events)
    await sendEvent(tool, config, {
      id: crypto.randomUUID(),
      type: "test",
      occurredAt: new Date(),
      data: { message: "" },
    });
  return "connected";
}

/** Removes a connection the merchant ended, and Foxhound from the tool when nothing else there uses it. A Slack
 *  workspace has one token for every channel. */
export async function disconnectTool(env: Env, db: Db, tool: Integration): Promise<void> {
  await removeIntegration(db, tool.accountId, tool.id);
  if (!isOAuthTool(tool.kind)) return;
  const workspace = tool.externalId!.split(":")[0]!;
  const others = await countRows(
    db,
    integrations,
    and(eq(integrations.kind, tool.kind), like(integrations.externalId, `${workspace}%`)),
  );
  if (others > 0) return;
  const { token } = await openConfig(env, tool.sealedConfig);
  try {
    await timedFetch(PROVIDERS[tool.kind].revokeUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
  } catch (error) {
    // Foxhound has already let go of it; the workspace's own settings can remove the app too.
    logEvent("integration_revoke_failed", { kind: tool.kind, error: errorMessage(error) });
  }
}

/** Intercom's word that a workspace removed the app is not signed, so its token is asked before it is believed. */
export async function intercomRemoved(env: Env, db: Db, workspace: string): Promise<void> {
  const found = await findByExternalId(db, "intercom", workspace);
  const tool = found && (await getIntegration(db, found.accountId, found.id));
  if (!tool) return;
  const { token } = await openConfig(env, tool.sealedConfig);
  if (!(await intercomWorkspace(token!))) await removeIntegration(db, tool.accountId, tool.id);
}
