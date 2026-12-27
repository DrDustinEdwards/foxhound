import { verifyCardUpdateToken } from "~/lib/card-update/token";
import { CARD_UPDATE_PATH, ENGAGEMENT_CLICK_PATH } from "~/lib/email/constants";
import { verifyEngagementToken } from "~/lib/engagement/token";

// No recovery or win-back email leaves without its link: the send succeeds and the step is claimed, so nothing
// downstream notices a lost recovery and billable click. A card-update token carries its issue time, so a retry
// mints a link that differs from the one in the cached body.

// An unclosed comment runs to the end of the body, as a browser reads it.
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
// An `<a>` start tag only (not `<abbr>` or `<area>`). Quoted values are consumed whole, so a `>` inside one does
// not end the tag.
const ANCHOR_TAG = /<a(?=[\s>/])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
// Walking attributes one by one keeps `data-href`, and `href=` inside another value, from reading as the href.
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Ignores comments. */
export function hrefsIn(bodyHtml: string): string[] {
  const out: string[] = [];
  const html = bodyHtml.replace(COMMENT, "");
  for (const tag of html.matchAll(ANCHOR_TAG)) {
    for (const attr of (tag[1] ?? "").matchAll(ATTRIBUTE)) {
      if (attr[1].toLowerCase() !== "href") continue;
      out.push(attr[2] ?? attr[3] ?? attr[4] ?? "");
      // A browser uses the first href.
      break;
    }
  }
  return out;
}

export function linksTo(bodyHtml: string, mintedUrl: string): boolean {
  if (!mintedUrl) return false;
  return hrefsIn(bodyHtml).includes(mintedUrl);
}

/** Must open this step's click record, wrapping the merchant's card page or this payment's /p/ page. */
export interface RecoveryLinkTarget {
  baseUrl: string;
  mintedUrl: string;
  stepId: string;
  accountId: string;
  failedPaymentId: string;
  updatePageUrl?: string | null;
}

function tokenAfter(url: string, baseUrl: string, path: string): string | null {
  const prefix = `${baseUrl}${path}/`;
  if (!url.startsWith(prefix)) return null;
  const token = url.slice(prefix.length);
  return token.length > 0 && !token.includes("/") ? token : null;
}

/** The exact minted URL, or a click link an earlier attempt minted for this step that still opens the right page. */
export async function storedCopyCarriesRecoveryLink(
  env: Env,
  bodyHtml: string,
  target: RecoveryLinkTarget,
): Promise<boolean> {
  if (linksTo(bodyHtml, target.mintedUrl)) return true;
  for (const href of hrefsIn(bodyHtml)) {
    const clickToken = tokenAfter(href, target.baseUrl, ENGAGEMENT_CLICK_PATH);
    if (!clickToken) continue;
    const click = await verifyEngagementToken(env, clickToken);
    if (
      !click ||
      click.kind !== "click" ||
      click.stepId !== target.stepId ||
      click.accountId !== target.accountId ||
      !click.url
    ) {
      continue;
    }
    if (target.updatePageUrl && click.url === target.updatePageUrl) return true;
    const cardToken = tokenAfter(click.url, target.baseUrl, CARD_UPDATE_PATH);
    if (!cardToken) continue;
    const card = await verifyCardUpdateToken(env, cardToken);
    if (
      card &&
      card.failedPaymentId === target.failedPaymentId &&
      card.accountId === target.accountId
    ) {
      return true;
    }
  }
  return false;
}

export interface ResubscribeLinkTarget {
  baseUrl: string;
  mintedUrl: string;
  sequenceId: string;
  stepNumber: number;
  accountId: string;
}

/** The exact minted URL, or a still-live /p/ link an earlier tick minted for the same sequence and step. */
export async function storedCopyCarriesResubscribeLink(
  env: Env,
  bodyHtml: string,
  target: ResubscribeLinkTarget,
): Promise<boolean> {
  if (linksTo(bodyHtml, target.mintedUrl)) return true;
  for (const href of hrefsIn(bodyHtml)) {
    const cardToken = tokenAfter(href, target.baseUrl, CARD_UPDATE_PATH);
    if (!cardToken) continue;
    const card = await verifyCardUpdateToken(env, cardToken);
    if (
      card &&
      card.winBackSequenceId === target.sequenceId &&
      card.winBackStepNumber === target.stepNumber &&
      card.accountId === target.accountId
    ) {
      return true;
    }
  }
  return false;
}
