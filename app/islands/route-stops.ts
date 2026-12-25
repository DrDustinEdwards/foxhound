import { showStop } from "../lib/marketing/route-stop";

// An island (devkit ./islands): the schedule chart (components/route-lines.tsx) on a page that does not hydrate. A stop's
// label shows under a pointer through CSS; a phone has no pointer, so a tap opens it.
export default function start(el: HTMLElement): void {
  el.addEventListener("click", (event) => showStop(el, event.target));
}
