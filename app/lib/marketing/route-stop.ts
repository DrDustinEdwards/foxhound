/** A tap on a schedule stop opens its label and closes any other; a tap anywhere else in the chart closes it. Shared by the
 * schedule chart (components/route-lines.tsx) and its island (islands/route-stops.ts). */
export function showStop(chart: Element, target: EventTarget | null): void {
  const cell = target instanceof Element ? target.closest(".fh-route-track > span:has(i)") : null;
  for (const open of chart.querySelectorAll("[data-open]"))
    if (open !== cell) open.removeAttribute("data-open");
  cell?.toggleAttribute("data-open");
}
