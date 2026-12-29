import { jsonResponse } from "@dustinedwards/site-runtime/http";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { and, eq, like } from "drizzle-orm";

import { getDb, integrations, type Db } from "~/db";
import { appOrigin } from "~/lib/app-origin";
import { summaryFigures } from "~/lib/stripe-app/objects.server";

import { customerByEmail } from "./customer.server";
import { slackChannel } from "./oauth.server";
import { plain } from "./slack-message";
import { findByExternalId, removeIntegration } from "./store.server";

// What Slack sends us: the /foxhound command, and word that a workspace removed the app.

/** Only the person who typed the command sees the answer. */
const answer = (...lines: string[]) =>
  jsonResponse({ response_type: "ephemeral", text: lines.join("\n") });

const HELP = [
  "`/foxhound` shows failed payments and open disputes.",
  "`/foxhound name@example.com` looks up one customer.",
];

async function summary(db: Db, accountId: string, origin: string): Promise<Response> {
  const figures = await summaryFigures(
    db,
    { accountId, connectionId: null, sole: false },
    Date.now(),
  );
  const amounts = (list: { cents: number; currency: string }[]) =>
    list.map(({ cents, currency }) => formatMoney(cents, currency)).join(", ") || "None";
  return answer(
    `*Recovered this month:* ${amounts(figures.recoveredThisMonth)}`,
    `*Being recovered:* ${amounts(figures.atRisk)} (${figures.activeSequenceCount})`,
    `*Open disputes:* ${figures.openDisputeCount}, ${figures.disputesDueSoonCount} due soon`,
    `<${origin}/console|Open Foxhound>`,
  );
}

/** Answers in a connected channel alone: anyone in the workspace can type the command anywhere. */
export async function slackCommand(env: Env, form: URLSearchParams): Promise<Response> {
  // Slack checks the address's certificate this way.
  if (form.has("ssl_check")) return new Response(null);
  const db = getDb(env);
  const origin = appOrigin(env);
  const text = (form.get("text") ?? "").trim();
  if (text === "help") return answer(...HELP);
  const channel = await findByExternalId(
    db,
    "slack",
    slackChannel(form.get("team_id") ?? "", form.get("channel_id") ?? ""),
  );
  if (!channel)
    return answer(
      "This channel is not connected to Foxhound.",
      `The account owner can connect it in <${origin}/settings/integrations|Settings, Integrations>.`,
    );
  if (text === "") return summary(db, channel.accountId, origin);
  if (!/^\S+@\S+$/.test(text)) return answer(...HELP);
  const { lines } = await customerByEmail(db, channel.accountId, origin, text);
  if (lines.length === 0)
    return answer(`Nothing for ${plain(text)}: no failed payment, dispute, or expiring card.`);
  return answer(
    ...lines.map(({ title, detail, url }) =>
      [url ? `*<${url}|${plain(title)}>*` : `*${plain(title)}*`, plain(detail)].join(" · "),
    ),
  );
}

/** The workspace removed the app: its channels take nothing more. */
async function removeWorkspace(db: Db, team: string): Promise<void> {
  const rows = await db
    .select({ id: integrations.id, accountId: integrations.accountId })
    .from(integrations)
    .where(
      and(eq(integrations.kind, "slack"), like(integrations.externalId, slackChannel(team, "%"))),
    );
  for (const { id, accountId } of rows) await removeIntegration(db, accountId, id);
}

export async function slackEvent(
  env: Env,
  body: { type?: string; challenge?: string; team_id?: string; event?: { type?: string } },
): Promise<Response> {
  if (body.type === "url_verification") return jsonResponse({ challenge: body.challenge });
  if (body.event?.type === "app_uninstalled" && body.team_id)
    await removeWorkspace(getDb(env), body.team_id);
  return new Response(null);
}
