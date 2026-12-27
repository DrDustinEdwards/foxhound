import { Fragment } from "react";

/** The text with its `code` spans (a decline code's name, written in backticks) as code. */
export function CodeText({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    i % 2 ? (
      <code key={i} className="fh-mono fh-text">
        {part}
      </code>
    ) : (
      part
    ),
  );
}

/** The text with a place to wrap after each underscore, so a long code name breaks there on a phone. */
export function BreakableCode({ text }: { text: string }) {
  return text.split("_").map((part, i) => (
    <Fragment key={i}>
      {i > 0 ? (
        <>
          _<wbr />
        </>
      ) : null}
      {part}
    </Fragment>
  ));
}
