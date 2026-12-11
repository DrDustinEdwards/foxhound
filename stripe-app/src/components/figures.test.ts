import { formatDate } from "./figures";

describe("formatDate", () => {
  it("writes a date as Jan 3, 2021", () => {
    expect(formatDate("2021-01-03T12:00:00.000Z")).toBe("Jan 3, 2021");
  });
});
