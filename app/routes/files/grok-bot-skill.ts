import skill from "../../../integrations/grok-bot/skill.md?raw";

// The file a copy of the Grok bot loads when its owner says "Update yourself". Copies hold this address, so it must not move.
export function loader() {
  return new Response(skill, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
