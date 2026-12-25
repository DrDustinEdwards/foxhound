import { usePrefersReducedMotion } from "capsomer/react/hooks";
import { useEffect, useRef, useState } from "react";

import { StripePanel } from "~/components/home-parts";
import {
  FINAL_FRAME,
  FRAMES,
  FRESH_MS,
  HERO_PAYMENTS,
  IN_RECOVERY_LABEL,
  RECOVERED_LABEL,
} from "~/lib/marketing/hero-panel-frames";

// The home hero: the app's panel on the Stripe home page, its figures moving as three sample payments are recovered.
// Under prefers-reduced-motion it settles on the final frame and schedules nothing: an auto-playing loop with no pause
// control fails WCAG 2.2.2. Scrolled off screen, it waits. On a page that does not hydrate, islands/hero-panel.ts plays the same frames on this markup
// through its data-hero attributes.
export function HeroPanel() {
  const reducedMotion = usePrefersReducedMotion();
  const [tickIndex, setTickIndex] = useState(0);
  // A figure that just changed is marked for a moment, as the island marks it.
  const [fresh, setFresh] = useState(false);

  // The loop runs only while the panel is on screen, and picks up where it stopped.
  const panel = useRef<HTMLDivElement>(null);
  const at = useRef(0);
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? true));
    if (panel.current) watch.observe(panel.current);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (reducedMotion || !onScreen) return;
    let frameTimer: ReturnType<typeof setTimeout>;
    let freshTimer: ReturnType<typeof setTimeout>;
    const advance = () => {
      at.current = (at.current + 1) % FRAMES.length;
      setTickIndex(at.current);
      // The loop's return to its start is a reset, not news.
      setFresh(at.current > 0);
      clearTimeout(freshTimer);
      freshTimer = setTimeout(() => setFresh(false), FRESH_MS);
      frameTimer = setTimeout(advance, FRAMES[at.current]!.holdMs);
    };
    frameTimer = setTimeout(advance, FRAMES[at.current]!.holdMs);
    return () => {
      clearTimeout(frameTimer);
      clearTimeout(freshTimer);
    };
  }, [reducedMotion, onScreen]);

  const mark = fresh && !reducedMotion ? "" : undefined;
  const index = reducedMotion ? FINAL_FRAME : tickIndex;
  const frame = FRAMES[index]!;

  return (
    <div ref={panel} className="fh-hero-panel" data-island="hero-panel">
      <StripePanel
        caption="The Foxhound panel on your Stripe home page and the three payments behind it, with sample data"
        below={
          <ul role="list" className="fh-hero-payments fh-small">
            {HERO_PAYMENTS.map((payment, i) => (
              <li key={payment.amount} data-recovered={i < index ? "" : undefined}>
                <span className="fh-medium fh-text">{payment.amount}</span>
                <span className="fh-soft">{payment.why}</span>
                <span className="fh-hero-status" data-hero="status">
                  {i < index ? RECOVERED_LABEL : IN_RECOVERY_LABEL}
                </span>
              </li>
            ))}
          </ul>
        }
      >
        <dl className="fh-home-panel-figures">
          <div>
            <dt className="fh-soft">Recovered this month</dt>
            <dd className="fh-hero-figure fh-green" data-hero="recovered" data-fresh={mark}>
              {frame.recovered}
            </dd>
          </div>
          <div>
            <dt className="fh-soft">Recovery rate</dt>
            <dd className="fh-hero-figure fh-text" data-hero="rate" data-fresh={mark}>
              {frame.rate}
            </dd>
          </div>
          <div>
            <dt className="fh-soft">At risk now</dt>
            <dd className="fh-hero-figure fh-text" data-hero="atRisk" data-fresh={mark}>
              {frame.atRisk}
            </dd>
            <dd className="fh-small fh-soft" data-hero="inRecovery">
              {frame.inRecovery}
            </dd>
          </div>
          <div>
            <dt className="fh-soft">Open disputes</dt>
            <dd className="fh-hero-figure fh-text">1</dd>
          </div>
        </dl>
      </StripePanel>
    </div>
  );
}
