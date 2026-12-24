/** How far inside a letter's edge the amber starts, in CSS pixels, for body-size and display-size text. */
const INSET = { "fh-amber-ink": 0.4, "fh-amber-ink-large": 0.8 } as const;
/** The share of a blurred edge's opacity reached one inset inside it (the normal curve at 1 and at 1.25 deviations). */
const CUT = { "fh-amber-ink": 0.81, "fh-amber-ink-large": 0.89 } as const;
const EDGE = 8;
/** Two tests of the paint, each written into opacity, that only the dark amber passes together. The first wants red well above blue, which drops white, the page ground, the amber tint behind a pill or button, ink and green. The second wants green high for its red, which drops red and orange figures. */
const WARM = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  4 0 -4 -0.6 0";
const NOT_RED = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -4.5 12 -7.5 -0.6 0";

/** The two filters amber-ink.css points light-theme amber text at: each fills the inside of the element's dark amber letters and icons with the brand amber and leaves the dark amber as the rim. A blur and a threshold, not feMorphology, whose radius rounds to whole device pixels and so differs from screen to screen. */
export function AmberInkFilters() {
  return (
    <svg className="fh-amber-ink-defs" aria-hidden="true" focusable="false">
      {(Object.keys(INSET) as (keyof typeof INSET)[]).map((id) => (
        <filter key={id} id={id} colorInterpolationFilters="sRGB">
          <feColorMatrix in="SourceGraphic" type="matrix" values={WARM} result="warm" />
          <feColorMatrix in="SourceGraphic" type="matrix" values={NOT_RED} />
          <feComposite operator="in" in2="warm" />
          <feGaussianBlur stdDeviation={INSET[id]} />
          <feComponentTransfer result="inside">
            <feFuncA type="linear" slope={EDGE} intercept={0.5 - EDGE * CUT[id]} />
          </feComponentTransfer>
          <feFlood floodColor="var(--header-brand)" />
          <feComposite operator="in" in2="inside" result="fill" />
          <feMerge>
            <feMergeNode in="SourceGraphic" />
            <feMergeNode in="fill" />
          </feMerge>
        </filter>
      ))}
    </svg>
  );
}
