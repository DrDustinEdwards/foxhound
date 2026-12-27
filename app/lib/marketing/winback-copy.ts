import { plural } from "@drdustinedwards/site-helpers/text";
import { WINBACK_STEP1_HOURS, WINBACK_UNFLAGGED_STEP1_HOURS } from "~/lib/constants";

// The one Recovery timing Intelligence changes (resolveWinbackStep1Offset, webhooks/process.ts). The sentence
// omits the winback_priority flag because nothing writes it yet (WINBACK_PRIORITY_ACTION has no producer).

export const INTELLIGENCE_WINBACK_SENTENCE = `On an account with Intelligence, the first win-back email after a cancellation waits ${plural(WINBACK_UNFLAGGED_STEP1_HOURS, "hour")} instead of ${plural(WINBACK_STEP1_HOURS, "hour")}.`;
