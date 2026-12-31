import { expect, it } from "vitest";

import { loader } from "~/routes/files/grok-bot-skill";

// A copy of the bot keeps its old skill unless the file begins this way, so renaming the skill would end every copy's updates.
it("serves the skill in the form a copy of the bot accepts", async () => {
  const skill = await loader().text();
  expect(skill).toMatch(/^---\nname: Handle a dispute or decline\n/);
  expect(skill).toContain("https://foxhoundapp.com/grok-bot/skill.md");
});
