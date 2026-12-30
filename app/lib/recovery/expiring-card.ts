// Expiring-card pre-dunning (PRICING.md).

/** Expiry month (1-based) this month or next month. */
export function isCardExpiringSoon(expiresYear: number, expiresMonth: number, now: Date): boolean {
  const cardIndex = expiresYear * 12 + (expiresMonth - 1);
  const nowIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return cardIndex >= nowIndex && cardIndex <= nowIndex + 1;
}

/** Strictly before the current month. */
export function isCardExpired(expiresYear: number, expiresMonth: number, now: Date): boolean {
  const cardIndex = expiresYear * 12 + (expiresMonth - 1);
  const nowIndex = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return cardIndex < nowIndex;
}
