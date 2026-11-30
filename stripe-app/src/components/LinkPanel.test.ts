import { FoxhoundError } from "../lib/foxhound";
import { refusalMessage } from "./LinkPanel";

describe("refusal messages", () => {
  it("tells an account held elsewhere from any other refused link", () => {
    expect(refusalMessage(new FoxhoundError("link_refused", "held_elsewhere"))).toMatch(
      "another Foxhound account",
    );
    expect(refusalMessage(new FoxhoundError("link_refused", "not_owner"))).toMatch("as an owner");
  });
});
