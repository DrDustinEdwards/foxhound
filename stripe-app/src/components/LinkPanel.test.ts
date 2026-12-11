import { FoxhoundError } from "../lib/foxhound";
import { refusalMessage } from "./LinkPanel";

describe("refusal messages", () => {
  it("tells an account held elsewhere from any other refused link", () => {
    expect(refusalMessage(new FoxhoundError("link_refused", "held_elsewhere"))).toMatch(
      "another Foxhound account",
    );
    expect(refusalMessage(new FoxhoundError("link_refused", "not_owner"))).toMatch("as an owner");
    expect(refusalMessage(new FoxhoundError("link_refused", "test_account"))).toMatch(
      "can't be linked to a Foxhound test account",
    );
  });

  it("tells a wrong code, which can be typed again, from a request that ran out of tries", () => {
    expect(refusalMessage(new FoxhoundError("wrong_code"))).toMatch("try again");
    expect(refusalMessage(new FoxhoundError("code_locked"))).toMatch("get a new one");
  });
});
