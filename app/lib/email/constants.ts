/** Authenticated send domain (warmed independently of Worker routing). */
const EMAIL_SEND_DOMAIN = "send.foxhoundapp.com";
/** Merchant dunning From address; the merchant display name is prefixed per send. */
export const EMAIL_FROM_ADDRESS = `recovery@${EMAIL_SEND_DOMAIN}`;
/** Platform auth mail, kept off the dunning domain so their reputations never mix. Never for merchant-customer sends. */
const EMAIL_AUTH_DOMAIN = "auth.foxhoundapp.com";
/** Auth mail only (sendTransactionalEmail); never EMAIL_FROM_ADDRESS. */
export const EMAIL_AUTH_SENDER_ADDRESS = `noreply@${EMAIL_AUTH_DOMAIN}`;
/**
 * Amazon SES, which delivers customer mail for a merchant's own verified domain. The region and the configuration
 * set's name are fixed by the stack that makes them (aws/ses-sending.json).
 */
export const SES_REGION = "us-west-2";
export const SES_CONFIGURATION_SET = "foxhound-merchant-mail";
/** The header EventBridge sends SES_EVENTS_SECRET in, to /webhooks/ses. */
export const SES_EVENTS_HEADER = "x-foxhound-ses-secret";
/** CAN-SPAM one-click unsubscribe and hosted card-update paths. */
export const UNSUBSCRIBE_PATH = "/u";
export const CARD_UPDATE_PATH = "/p";
/** Engagement tracking path bases (first-party open pixel + click redirect). */
export const ENGAGEMENT_OPEN_PATH = "/e/o";
export const ENGAGEMENT_CLICK_PATH = "/e/c";
/** Shaped like its siblings so it is indistinguishable in the markup. */
export const ENGAGEMENT_HONEYPOT_PATH = "/e/h";

/** Sooner than this after the send is `too_fast`: link scanners fetch on delivery with a browser user agent. */
export const CLICK_SUSPECT_MIN_SECONDS = 60;
export const CLICK_SUSPECT_MIN_MS = CLICK_SUSPECT_MIN_SECONDS * 1000;
/** A click this close to a fetch of the email's hidden link, before or after it, is `honeypot`: the same scanner
 *  followed every link. Farther apart, they are two visitors. */
export const CLICK_SUSPECT_TRAP_MS = 5 * 60 * 1000;

/** Stored on recovery_steps.click_suspect_reason. */
export const CLICK_SUSPECT_TOO_FAST = "too_fast";
export const CLICK_SUSPECT_HONEYPOT = "honeypot";
