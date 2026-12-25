import { mountTurnstile } from "@dustinedwards/site-runtime/turnstile";

// Long enough for a visitor Cloudflare asks to tick its box.
const CHECK_WAIT_MS = 90_000;

/** One Turnstile token for one generation: the widget is drawn into `el` when the visitor asks, and removed once it answers.
 *  With no site key (the bot check is off) or no answer in time it is "", which the route refuses when the check is on. */
export function botCheckToken(
  el: HTMLElement | null,
  siteKey: string | undefined,
): Promise<string> {
  if (!el || !siteKey) return Promise.resolve("");
  return new Promise((resolve) => {
    const done = (token: string) => {
      clearTimeout(waited);
      remove();
      resolve(token);
    };
    const waited = setTimeout(() => done(""), CHECK_WAIT_MS);
    const remove = mountTurnstile(el, siteKey, { onToken: done });
  });
}
