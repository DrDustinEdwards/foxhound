// Expiring-card pre-dunning (PRICING.md differentiator): alert a customer BEFORE their card
// expires, so the payment never fails in the first place.

/**
 * True when a card with expiry (expiresYear, expiresMonth, 1-based) is at or past its final usable
 * month, or expires next month.
 */
export function isCardExpiringSoon(expiresYear: number, expiresMonth: number, now: Date): boolean {
  const cardIndex = expiresYear * 12 + (expiresMonth - 1);
  const nowIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
  // Already expired (before this month) OR expiring within the lookahead window.
  return cardIndex <= nowIndex + 1;
}

/** True when the card's expiry month is strictly before the current month. */
export function isCardExpired(expiresYear: number, expiresMonth: number, now: Date): boolean {
  const cardIndex = expiresYear * 12 + (expiresMonth - 1);
  const nowIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return cardIndex < nowIndex;
}
