// Shared wiring for the free-tool islands. The page does not hydrate, so the island listens
// for input and writes the same result the React render would.

export function fieldValue(root: HTMLElement, name: string): string {
  const field = root.querySelector(`[name="${name}"]`);
  if (field && "value" in field && typeof field.value === "string") return field.value;
  return "";
}

export function watchTool(root: HTMLElement, apply: () => void): void {
  root.querySelector("form")?.addEventListener("submit", (event) => event.preventDefault());
  root.addEventListener("input", apply);
  root.addEventListener("change", apply);
  apply();
}
