/** A tap on a schedule stop opens its label and closes any other. Shared by the chart and its island. */
export function showStop(chart: Element, target: EventTarget | null): void {
  const cell = target instanceof Element ? target.closest(".fh-route-track > span:has(i)") : null;
  for (const open of chart.querySelectorAll("[data-open]"))
    if (open !== cell) open.removeAttribute("data-open");
  cell?.toggleAttribute("data-open");
}
