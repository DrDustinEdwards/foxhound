// Stripe sends times as Unix seconds. 0 is read as the epoch like any other number.

export function stripeMs(seconds: number): number;
export function stripeMs(seconds: number | null | undefined): number | null;
export function stripeMs(seconds: number | null | undefined): number | null {
  return typeof seconds === "number" && Number.isFinite(seconds) ? seconds * 1000 : null;
}

export function stripeDate(seconds: number): Date;
export function stripeDate(seconds: number | null | undefined): Date | null;
export function stripeDate(seconds: number | null | undefined): Date | null {
  const ms = stripeMs(seconds);
  return ms === null ? null : new Date(ms);
}
