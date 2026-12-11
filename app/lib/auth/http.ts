/** Copies a Better Auth response's Set-Cookie headers onto `headers`, so an action's own redirect keeps the session cookie. */
export function forwardSetCookie(from: Response, headers = new Headers()): Headers {
  for (const cookie of from.headers.getSetCookie()) {
    headers.append("Set-Cookie", cookie);
  }
  return headers;
}
