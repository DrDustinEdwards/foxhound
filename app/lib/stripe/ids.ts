// Stripe returns a related object expanded or as its bare id, depending on `expand`.
export function asId(ref: string | { id?: string } | null | undefined): string | null {
  if (!ref) return null;
  return typeof ref === "string" ? ref : (ref.id ?? null);
}
