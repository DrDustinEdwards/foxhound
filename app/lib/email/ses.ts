import type { EmailBinding } from "@dustinedwards/site-runtime/email";
import { AwsClient } from "aws4fetch";

import { SES_CONFIGURATION_SET, SES_REGION } from "./constants";

// Amazon SES's v2 API (docs.aws.amazon.com/ses/latest/APIReference-V2): the delivery route for a merchant's own verified
// domain, and that domain's identity. SES sends the message send.ts built, unchanged.

export interface SesConfig {
  accessKeyId: string;
  secretAccessKey: string;
}

/** SES's keys, or null while any of the three secrets is unset. The events secret counts: without it bounces and
 *  complaints would be refused at /webhooks/ses and never suppressed. */
export function sesConfig(env: Env): SesConfig | null {
  const { SES_ACCESS_KEY_ID: accessKeyId, SES_SECRET_ACCESS_KEY: secretAccessKey } = env;
  return accessKeyId && secretAccessKey && env.SES_EVENTS_SECRET
    ? { accessKeyId, secretAccessKey }
    : null;
}

/** SES answered and did not take the message, so sending it another way cannot send it twice. */
export const SES_REFUSED = "ses_refused";

class SesError extends Error {
  readonly code: string;
  constructor(
    readonly status: number,
    /** SES's exception name (AlreadyExistsException, MessageRejected, ...). */
    readonly type: string,
    detail: string,
  ) {
    super(`SES ${status} ${type}: ${detail}`);
    // 429 is worth the caller's own retry; a 5xx may have been accepted.
    this.code = status >= 400 && status < 500 && status !== 429 ? SES_REFUSED : "ses_unavailable";
  }
}

const TIMEOUT_MS = 15_000;

async function call(config: SesConfig, method: string, path: string, body?: unknown) {
  // No retries of its own: a repeated SendEmail can send twice.
  const client = new AwsClient({ ...config, service: "ses", region: SES_REGION, retries: 0 });
  const response = await client.fetch(`https://email.${SES_REGION}.amazonaws.com/v2/email${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  if (response.ok) return text ? (JSON.parse(text) as unknown) : null;
  const type = response.headers.get("x-amzn-errortype")?.split(":")[0] ?? "error";
  throw new SesError(response.status, type, text.slice(0, 300));
}

const WORD_BYTES = 45;

/** A display name for a From header: quoted when ASCII, else RFC 2047 encoded-words, which SES requires. */
function headerName(name: string): string {
  if (/^[ -~]*$/.test(name)) return `"${name.replace(/(["\\])/g, "\\$1")}"`;
  const words: string[] = [];
  let word = "";
  for (const char of name) {
    if (Buffer.byteLength(word + char) > WORD_BYTES) {
      words.push(word);
      word = "";
    }
    word += char;
  }
  return [...words, word].map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join(" ");
}

/** SES as a send binding, so site-runtime's sendEmail guards and redacts it as it does Cloudflare's. */
export function sesBinding(config: SesConfig): EmailBinding {
  return {
    async send(message: EmailSendMessage) {
      const { from, to, subject, html, text, replyTo, headers } = message;
      const utf8 = (Data: string) => ({ Data, Charset: "UTF-8" });
      const sent = (await call(config, "POST", "/outbound-emails", {
        FromEmailAddress: from.name ? `${headerName(from.name)} <${from.email}>` : from.email,
        Destination: { ToAddresses: [to] },
        ...(replyTo ? { ReplyToAddresses: [replyTo] } : {}),
        Content: {
          Simple: {
            Subject: utf8(subject),
            Body: { Html: utf8(html), Text: utf8(text) },
            Headers: Object.entries(headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
          },
        },
        ConfigurationSetName: SES_CONFIGURATION_SET,
      })) as { MessageId?: string } | null;
      return { messageId: sent?.MessageId };
    },
  };
}

const identityPath = (domain: string) => `/identities/${encodeURIComponent(domain)}`;

const isType = (err: unknown, type: string) => err instanceof SesError && err.type === type;

/** Delete the domain's identity; one that is already gone is a success. */
export async function deleteDomainIdentity(config: SesConfig, domain: string): Promise<void> {
  try {
    await call(config, "DELETE", identityPath(domain));
  } catch (err) {
    if (!isType(err, "NotFoundException")) throw err;
  }
}

/** Create the domain's identity, signed with this claim's DKIM key. An identity left by an earlier claim is replaced,
 *  so records published for that claim verify nothing here. */
export async function createDomainIdentity(
  config: SesConfig,
  input: { domain: string; selector: string; privateKey: string },
): Promise<void> {
  const create = () =>
    call(config, "POST", "/identities", {
      EmailIdentity: input.domain,
      ConfigurationSetName: SES_CONFIGURATION_SET,
      DkimSigningAttributes: {
        DomainSigningSelector: input.selector,
        DomainSigningPrivateKey: input.privateKey,
      },
    });
  try {
    await create();
  } catch (err) {
    if (!isType(err, "AlreadyExistsException")) throw err;
    await deleteDomainIdentity(config, input.domain);
    await create();
  }
}

/** Whether SES finds the DKIM record of the claim with this selector. "unknown" is a DNS lookup that failed for now;
 *  "absent", that SES holds no identity made for this claim. */
export async function domainVerification(
  config: SesConfig,
  { domain, selector }: { domain: string; selector: string },
): Promise<"verified" | "unverified" | "unknown" | "absent"> {
  try {
    const identity = (await call(config, "GET", identityPath(domain))) as {
      VerifiedForSendingStatus?: boolean;
      DkimAttributes?: { Status?: string; Tokens?: string[] };
    } | null;
    // For a key we supplied, Tokens is its selector.
    if (!identity?.DkimAttributes?.Tokens?.includes(selector)) return "absent";
    const dkim = identity.DkimAttributes.Status;
    if (dkim === "TEMPORARY_FAILURE") return "unknown";
    // Both: a domain SES would send for without a signature fails the merchant's DMARC.
    return identity.VerifiedForSendingStatus === true && dkim === "SUCCESS"
      ? "verified"
      : "unverified";
  } catch (err) {
    if (isType(err, "NotFoundException")) return "absent";
    throw err;
  }
}
