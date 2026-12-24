/** How far inside a letter's edge the amber starts, in CSS pixels. */
const INSET = 0.8;
/** The share of a blurred edge's opacity reached one inset inside it (the normal curve at 1.25 deviations). */
const CUT = 0.89;
const EDGE = 8;
/** Two tests of the paint, each written into opacity, that only the dark amber passes together. The first wants red well above blue, which drops white, the page ground, the amber tint behind a pill or button, ink and green. The second wants green high for its red, which drops red and orange figures. */
const WARM = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  4 0 -4 -0.6 0";
const NOT_RED = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -4.5 12 -7.5 -0.6 0";

/** The filter amber-ink.css points large light-theme amber text at: it fills the inside of the element's dark amber letters with the brand amber and leaves the dark amber as the rim. A blur and a threshold, not feMorphology, whose radius rounds to whole device pixels and so differs from screen to screen. */
export function AmberInkFilters() {
  return (
    <svg className="fh-amber-ink-defs" aria-hidden="true" focusable="false">
      <filter id="fh-amber-ink" colorInterpolationFilters="sRGB">
        <feColorMatrix in="SourceGraphic" type="matrix" values={WARM} result="warm" />
        <feColorMatrix in="SourceGraphic" type="matrix" values={NOT_RED} />
        <feComposite operator="in" in2="warm" />
        <feGaussianBlur stdDeviation={INSET} />
        <feComponentTransfer result="inside">
          <feFuncA type="linear" slope={EDGE} intercept={0.5 - EDGE * CUT} />
        </feComponentTransfer>
        <feFlood />
        <feComposite operator="in" in2="inside" result="fill" />
        <feMerge>
          <feMergeNode in="SourceGraphic" />
          <feMergeNode in="fill" />
        </feMerge>
      </filter>
    </svg>
  );
}
