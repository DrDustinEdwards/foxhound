/// <reference types="chrome" />
import { calendarDays } from "capsomer/behavior/time";
import { list, type Case } from "./store";

/** Calendar days until the response is due. Null with no date, after it, or once marked done. */
export function daysLeft({ deadline, done }: Case, now = Date.now()): number | null {
  const due = Date.parse(deadline ?? "");
  return done || !(due >= now) ? null : calendarDays(now, due);
}

export async function showDaysLeft(): Promise<void> {
  const [next] = (await list("cases"))
    .map((dispute) => ({ dispute, days: daysLeft(dispute) ?? Infinity }))
    .sort((a, b) => a.days - b.days);
  const due = next && next.days < Infinity ? next : null;
  await chrome.action.setBadgeText({ text: due ? `${due.days}d` : "" });
  await chrome.action.setTitle({
    title: due
      ? `Capture this page. ${due.dispute.label}: ${dueText(due.days)}.`
      : "Capture this page",
  });
}

export function dueText(days: number): string {
  if (days === 0) return "due today";
  return days === 1 ? "1 day left" : `${days} days left`;
}
