import { timedFetch } from "@dustinedwards/site-runtime/http";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, eq, like, or } from "drizzle-orm";

import { integrations, type Db } from "~/db";
import { countRows } from "~/db/scope";
import { isUniqueConstraintError } from "~/lib/money/serializer";
import { encryptToken } from "~/lib/stripe/encryption";

import { sendEvent } from "./deliver.server";
import { offeredEvents, type EventType } from "./events";
import { LISTED } from "./listed";
import { SLACK_ENDED } from "./slack-post.server";
import {
  addIntegration,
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
  authorizeUrl(region?: string | null): string;
  scope?: string;
  /** What it is told from the start, or null for a tool that only asks. */
  events: EventType[] | null;
  /** The code for what it grants, or null when the tool refuses it. */
  exchange(form: Record<string, string>): Promise<Granted | null>;
  /** Whether the token still works. Throws when the tool cannot say. */
  alive(token: string): Promise<boolean>;
  /** Removes Foxhound on the other side. Throws when the tool refuses. */
  uninstall(env: Env, token: string): Promise<void>;
}

const post = (url: string, form: Record<string, string>) =>
  timedFetch(url, { method: "POST", body: new URLSearchParams(form) });

/** Whose token this is, or null once it is revoked. The token does not say which region its workspace is in, and each
 *  region answers only for its own. Only a 401 from every region means revoked: any other answer proves nothing. */
async function intercomWorkspace(token: string) {
  let unclear: number | undefined;
  for (const host of ["api.intercom.io", "api.eu.intercom.io", "api.au.intercom.io"]) {
    const response = await timedFetch(`https://${host}/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const { app } = response.ok
      ? ((await response.json()) as { app?: { id_code?: string; name?: string } })
      : {};
    if (app?.id_code) return { externalId: app.id_code, label: app.name || app.id_code };
    if (response.status !== 401) unclear = response.status;
  }
  if (unclear !== undefined) throw new Error(`Intercom answered ${unclear}`);
  return null;
}

/** Slack answers 200 and puts a refusal in the body. */
async function slackAnswer(method: string, form: Record<string, string>) {
  const response = await post(`https://slack.com/api/${method}`, form);
  return (await response.json()) as { ok: boolean; error?: string };
}

const PROVIDERS: Record<OAuthTool, Provider> = {
  // https://docs.slack.dev/authentication/installing-with-oauth
  slack: {
    // Without the signing secret its command could not be answered, so the tool is not offered.
    credentials: (env) => ({
      id: env.SLACK_SIGNING_SECRET ? env.SLACK_CLIENT_ID : undefined,
      secret: env.SLACK_CLIENT_SECRET,
    }),
    authorizeUrl: () => "https://slack.com/oauth/v2/authorize",
    // The webhook is how the owner picks the channel; chat:write is what lets a message be redrawn there.
    scope: "incoming-webhook,commands,chat:write,chat:write.public",
    events: offeredEvents("slack"),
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
    async alive(token) {
      const { ok, error } = await slackAnswer("auth.test", { token });
      if (ok || SLACK_ENDED.includes(error ?? "")) return ok;
      throw new Error(`Slack answered ${error}`);
    },
    // auth.revoke ends a token and leaves the app in the workspace.
    async uninstall({ SLACK_CLIENT_ID, SLACK_CLIENT_SECRET }, token) {
      const { ok, error } = await slackAnswer("apps.uninstall", {
        token,
        client_id: SLACK_CLIENT_ID ?? "",
        client_secret: SLACK_CLIENT_SECRET ?? "",
      });
      if (ok) return;
      // A workspace can keep this to its own admins. The token still ends.
      const revoked = await slackAnswer("auth.revoke", { token });
      throw new Error(`Slack answered ${error}${revoked.ok ? "" : `, then ${revoked.error}`}`);
    },
  },
  // https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth
  intercom: {
    credentials: (env) => ({ id: env.INTERCOM_CLIENT_ID, secret: env.INTERCOM_CLIENT_SECRET }),
    // Signing in with Google works only at the workspace's own region.
    authorizeUrl: (region) =>
      `https://app.${region === "eu" || region === "au" ? `${region}.` : ""}intercom.com/oauth`,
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
    alive: async (token) => (await intercomWorkspace(token)) !== null,
    async uninstall(_env, token) {
      const response = await timedFetch("https://api.intercom.io/auth/uninstall", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      if (!response.ok) throw new Error(`Intercom answered ${response.status}`);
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

export function authorizeAddress(
  env: Env,
  tool: OAuthTool,
  origin: string,
  state: string,
  region?: string | null,
): string {
  const { authorizeUrl, credentials, scope } = PROVIDERS[tool];
  const url = new URL(authorizeUrl(region));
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
    let added: string | null;
    try {
      added = await addIntegration(env, db, { accountId, kind: tool, events, ...granted });
    } catch (error) {
      // Another account connected the same channel or workspace since the read above.
      if (isUniqueConstraintError(error)) return "taken";
      throw error;
    }
    if (added === null) {
      // Nothing was kept, so the app the owner just approved comes back out of a workspace nothing else uses.
      await leaveWorkspace(env, db, tool, externalId.split(":")[0]!, async () => config.token!);
      return "full";
    }
  }
  // The channel hears that it is connected.
  if (provider.events)
    await sendEvent({ kind: tool, externalId }, config, {
      id: crypto.randomUUID(),
      type: "test",
      occurredAt: new Date(),
      data: { message: "" },
    });
  return "connected";
}

const workspaceOf = (tool: Integration) => tool.externalId!.split(":")[0]!;

/** A tool's connections to one workspace. Slack has one for each channel. */
const inWorkspace = (kind: string, workspace: string) =>
  and(
    eq(integrations.kind, kind),
    or(
      eq(integrations.externalId, workspace),
      like(integrations.externalId, slackChannel(workspace, "%")),
    ),
  );

/** Removes a connection the merchant ended, and Foxhound from the tool. False when the tool still lists Foxhound. */
export async function disconnectTool(env: Env, db: Db, tool: Integration): Promise<boolean> {
  await removeIntegration(db, tool.accountId, tool.id);
  return leaveTools(env, db, [tool]);
}

/** Uninstalls Foxhound from each workspace of connections already removed here, when nothing else uses it: a Slack
 *  workspace has one token for every channel. False when one refused. */
export async function leaveTools(env: Env, db: Db, tools: Integration[]): Promise<boolean> {
  const workspaces = new Map(
    tools
      .filter(({ kind }) => isOAuthTool(kind))
      .map((tool) => [`${tool.kind}:${workspaceOf(tool)}`, tool]),
  );
  const left = await Promise.all(
    [...workspaces.values()].map((tool) =>
      leaveWorkspace(
        env,
        db,
        tool.kind as OAuthTool,
        workspaceOf(tool),
        async () => (await openConfig(env, tool.sealedConfig)).token!,
      ),
    ),
  );
  return left.every(Boolean);
}

async function leaveWorkspace(
  env: Env,
  db: Db,
  kind: OAuthTool,
  workspace: string,
  token: () => Promise<string>,
): Promise<boolean> {
  try {
    if ((await countRows(db, integrations, inWorkspace(kind, workspace))) > 0) return true;
    await PROVIDERS[kind].uninstall(env, await token());
    return true;
  } catch (error) {
    // Foxhound has already let go of it and the token is gone, so nothing tries again: the workspace's own settings
    // remove the app, and the log names which workspace.
    logEvent("integration_uninstall_failed", { kind, workspace, error: errorMessage(error) });
    return false;
  }
}

/** The tool's word that a workspace removed the app. Intercom does not sign it, and Slack can repeat it after the
 *  owner has connected again, so each token is tried before its connection goes. */
export async function workspaceRemoved(
  env: Env,
  db: Db,
  tool: OAuthTool,
  workspace: string,
): Promise<void> {
  const rows = await db.select().from(integrations).where(inWorkspace(tool, workspace));
  for (const row of rows) {
    const { token } = await openConfig(env, row.sealedConfig);
    // Only the connection this token was read from: one renewed while the tool was asked stays.
    if (!(await PROVIDERS[tool].alive(token!)))
      await removeIntegration(db, row.accountId, row.id, row.sealedConfig);
  }
}
