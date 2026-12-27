// Stripe metadata keys for win-back.

export const WINBACK_SEQUENCE_METADATA_KEY = "win_back_sequence_id";
export const WINBACK_STEP_METADATA_KEY = "win_back_step_number";

/** Set to "off" on a subscription, a product or a price at Stripe, it stops win-back for it. */
export const WINBACK_METADATA_KEY = "foxhound_win_back";

export function readWinbackSequenceId(
  metadata: Record<string, string> | null | undefined,
): string | null {
  const value = metadata?.[WINBACK_SEQUENCE_METADATA_KEY];
  return value ? value : null;
}
