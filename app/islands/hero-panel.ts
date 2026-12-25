import {
  FINAL_FRAME,
  FRAMES,
  IN_RECOVERY_LABEL,
  RECOVERED_LABEL,
  REDUCED_MOTION_QUERY,
} from "../lib/marketing/hero-panel-frames";

const FRESH_MS = 1200;

// An island (devkit ./islands): the home hero's panel (components/hero-panel.tsx) on a page that does not hydrate.
// It plays the same frames on the server's markup, the first one drawn already; a figure that changed is marked
// fresh for a moment. Under prefers-reduced-motion it settles on the last frame and schedules nothing, and turning
// reduced motion on while the page is open stops it there.
export default function start(el: HTMLElement): void {
  const fresh = new Map<Element, ReturnType<typeof setTimeout>>();
  const draw = (index: number, mark: boolean) => {
    const frame = FRAMES[index]!;
    for (const name of ["recovered", "rate", "atRisk", "inRecovery"] as const) {
      const out = el.querySelector(`[data-hero="${name}"]`);
      if (!out || out.textContent === frame[name]) continue;
      out.textContent = frame[name];
      clearTimeout(fresh.get(out));
      out.toggleAttribute("data-fresh", mark);
      if (mark)
        fresh.set(
          out,
          setTimeout(() => out.removeAttribute("data-fresh"), FRESH_MS),
        );
    }
    // The first `index` payments are back.
    el.querySelectorAll(".fh-hero-payments > li").forEach((row, i) => {
      row.toggleAttribute("data-recovered", i < index);
      const status = row.querySelector('[data-hero="status"]');
      if (status) status.textContent = i < index ? RECOVERED_LABEL : IN_RECOVERY_LABEL;
    });
  };

  let frameTimer: ReturnType<typeof setTimeout> | undefined;
  const play = () => {
    let frame = 0;
    draw(0, false);
    const advance = () => {
      frame = (frame + 1) % FRAMES.length;
      // The loop's return to its start is a reset, not news.
      draw(frame, frame > 0);
      frameTimer = setTimeout(advance, FRAMES[frame]!.holdMs);
    };
    frameTimer = setTimeout(advance, FRAMES[0]!.holdMs);
  };

  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  const apply = () => {
    clearTimeout(frameTimer);
    if (query.matches) draw(FINAL_FRAME, false);
    else play();
  };
  query.addEventListener("change", apply);
  apply();
}
