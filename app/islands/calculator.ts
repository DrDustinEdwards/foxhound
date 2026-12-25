import { rangeFill } from "capsomer/behavior/range-slider";
import { calculatorFigures, fmt } from "../lib/marketing/calculator-math";

// An island (devkit ./islands): the home page's recovery calculator (components/recovery-calculator.tsx) on a page that does not hydrate, with the same math and words as the React one.
export default function start(
  el: HTMLElement,
  props: { stripeRecoveryRatePercent: number; recoveryFeeBps: number },
): void {
  const slider = (id: string) => el.querySelector<HTMLInputElement>(`#${id}`);
  const mrr = slider("mrr-slider");
  const failure = slider("failure-share-slider");
  const recovery = slider("recovery-share-slider");
  if (!mrr || !failure || !recovery) return;
  const set = (name: string, text: string) => {
    const out = el.querySelector(`[data-calc="${name}"]`);
    if (out) out.textContent = text;
  };
  const grow = (part: string, amount: number) =>
    el
      .querySelector<HTMLElement>(`.fh-calc-bar [data-calc-part="${part}"]`)
      ?.style.setProperty("flex-grow", String(amount));
  // Each slider's readout is RangeField's, at the end of its label's line (Capsomer's HTML contract).
  const readout = (input: HTMLInputElement, text: string) => {
    const out = input.closest(".cap-field")?.querySelector(".cap-range-field-value");
    if (out) out.textContent = text;
  };
  const sync = (input: HTMLInputElement, text: string) => {
    readout(input, text);
    input.setAttribute("aria-valuenow", input.value);
    input.setAttribute("aria-valuetext", text);
    input.style.setProperty(
      "--cap-range-fill",
      rangeFill(Number(input.value), Number(input.min), Number(input.max)),
    );
  };
  const update = () => {
    const values = {
      mrr: Number(mrr.value),
      failureShare: Number(failure.value),
      recoveryShare: Number(recovery.value),
    };
    const f = calculatorFigures({ ...values, ...props });
    sync(mrr, fmt(values.mrr));
    sync(failure, `${values.failureShare}%`);
    sync(recovery, `${values.recoveryShare}%`);
    set("failedRevenue", fmt(f.failedRevenue));
    set("stripeRecovers", fmt(f.stripeRecovers));
    set("foxhoundRecovers", fmt(f.foxhoundRecovers));
    set("stillUnpaid", fmt(f.stillUnpaid));
    set("foxhoundFee", fmt(f.foxhoundFee));
    set("netGainAnnual", fmt(f.netGainAnnual));
    set("netGain", fmt(f.netGain));
    grow("stripe", f.stripeRecovers);
    grow("foxhound", f.foxhoundRecovers);
    grow("unpaid", f.stillUnpaid);
  };
  for (const input of [mrr, failure, recovery]) input.addEventListener("input", update);
  // While a finger is on a slider, the answer stays in view (home-motion.css).
  el.addEventListener(
    "touchstart",
    (event) => el.toggleAttribute("data-dragging", event.target instanceof HTMLInputElement),
    { passive: true },
  );
  for (const end of ["touchend", "touchcancel"])
    el.addEventListener(end, () => el.removeAttribute("data-dragging"));
  // A slider the browser restored on back or forward keeps its place, so the figures follow it at once.
  update();
}
