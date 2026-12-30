import { jsonResponse } from "@dustinedwards/site-runtime/http";
import { formatMoney } from "@dustinedwards/site-runtime/money";

import { getDb, type Db } from "~/db";
import { appOrigin } from "~/lib/app-origin";
import { FAILED_PAYMENT_STATUS_ACTIVE } from "~/lib/constants";
import { summaryFigures } from "~/lib/stripe-app/objects.server";

import { customerByEmail } from "./customer.server";
import { slackChannel, workspaceRemoved } from "./oauth.server";
import { paymentProgress } from "./payment-progress.server";
import { headed, plain, progressBlocks } from "./slack-message";
import { findByExternalId } from "./store.server";

// What Slack sends us: the /foxhound command, and word that a workspace removed the app.

/** Only the person who typed the command sees the answer. Without blocks, the text is the whole of it. */
const answer = (lines: string[], blocks?: object[]) =>
  jsonResponse({ response_type: "ephemeral", text: lines.join("\n"), blocks });

const HELP = [
  "`/foxhound` shows failed payments and open disputes.",
  "`/foxhound name@example.com` looks up one customer.",
];

/** " (3)", and nothing for none. */
const counted = (count: number, what = "") => (count ? ` (${count}${what})` : "");

async function summary(db: Db, accountId: string, origin: string): Promise<Response> {
  const figures = await summaryFigures(
    db,
    { accountId, connectionId: null, sole: false },
    Date.now(),
  );
  const amounts = (list: { cents: number; currency: string }[]) =>
    list.map(({ cents, currency }) => formatMoney(cents, currency)).join(", ") || "None";
  const facts = [
    ["Recovered this month", amounts(figures.recoveredThisMonth)],
    ["Being recovered", amounts(figures.atRisk) + counted(figures.activeSequenceCount)],
    [
      "Open disputes",
      `${figures.openDisputeCount || "None"}${counted(figures.disputesDueSoonCount, " due soon")}`,
    ],
  ];
  return answer(
    facts.map((fact) => fact.join(": ")),
    [
      {
        ...headed("Foxhound", "", `${origin}/console`),
        fields: facts.map(([name, value]) => ({ type: "mrkdwn", text: `*${name}*\n${value}` })),
      },
    ],
  );
}

/** Answers in a connected channel alone: anyone in the workspace can type the command anywhere. */
export async function slackCommand(env: Env, form: URLSearchParams): Promise<Response> {
  // Slack checks the address's certificate this way.
  if (form.has("ssl_check")) return new Response(null);
  const db = getDb(env);
  const origin = appOrigin(env);
  const text = (form.get("text") ?? "").trim();
  if (text === "help") return answer(HELP);
  const channel = await findByExternalId(
    db,
    "slack",
    slackChannel(form.get("team_id") ?? "", form.get("channel_id") ?? ""),
  );
  if (!channel)
    return answer([
      "This channel is not connected to Foxhound.",
      `The account owner can connect it in <${origin}/settings/integrations|Settings, Integrations>.`,
    ]);
  if (text === "") return summary(db, channel.accountId, origin);
  if (!/^\S+@\S+$/.test(text)) return answer(HELP);
  const { lines, payments } = await customerByEmail(db, channel.accountId, origin, text);
  if (lines.length === 0)
    return answer([`Nothing for ${plain(text)}: no failed payment, dispute, or expiring card.`]);
  // The newest payment still being recovered is shown with its line.
  const open = payments.find(({ status }) => status === FAILED_PAYMENT_STATUS_ACTIVE);
  const progress = open && (await paymentProgress(db, channel.accountId, open.id));
  return answer(
    lines.map(({ title, detail }) => `${plain(title)} · ${plain(detail)}`),
    lines.flatMap(({ title, detail, url }) => [
      headed(plain(title), plain(detail), url),
      ...(url && url === open?.url && progress ? progressBlocks(url, progress) : []),
    ]),
  );
}

export async function slackEvent(
  env: Env,
  body: { type?: string; challenge?: string; team_id?: string; event?: { type?: string } },
): Promise<Response> {
  if (body.type === "url_verification") return jsonResponse({ challenge: body.challenge });
  if (body.event?.type === "app_uninstalled" && body.team_id)
    await workspaceRemoved(env, getDb(env), "slack", body.team_id);
  return new Response(null);
}
