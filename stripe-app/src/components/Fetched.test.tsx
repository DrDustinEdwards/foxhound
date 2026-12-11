import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Box, Button } from "@stripe/ui-extension-sdk/ui";
import { useState } from "react";

import { button, settle } from "../test-helpers";
import { Fetched } from "./Fetched";

describe("a read for the object a panel is open on", () => {
  it("starts over for a new object, and drops a late answer about the last one", async () => {
    const base = getMockContextProps();
    const answers: Record<string, (words: string) => void> = {};
    const load = (c: typeof base) =>
      new Promise<string>((resolve) => {
        answers[c.environment.objectContext!.id] = resolve;
      });
    const on = (id: string) => ({
      ...base,
      environment: { ...base.environment, objectContext: { id, object: "invoice" } },
    });
    const Harness = () => {
      const [id, setId] = useState("in_1");
      return (
        <Box>
          <Button onPress={() => setId("in_2")}>Next</Button>
          <Fetched context={on(id) as typeof base} load={load}>
            {(words) => <Box>{words}</Box>}
          </Fetched>
        </Box>
      );
    };
    const { wrapper, update } = render(<Harness />);
    await settle(update);
    button(wrapper, "Next")!.trigger("onPress");
    await settle(update);
    answers.in_1("about the first");
    await settle(update);
    expect(wrapper).not.toContainText("about the first");
    answers.in_2("about the second");
    await settle(update);
    expect(wrapper).toContainText("about the second");
  });
});
