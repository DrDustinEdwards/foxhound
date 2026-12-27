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

/** The text with each code name kept whole: it moves to the next line, and wraps after an underscore only where a whole line is too short
 *  for it. */
export function BreakableCode({ text }: { text: string }) {
  return text.split(" ").map((word, i) => (
    <Fragment key={i}>
      {i > 0 ? " " : null}
      {word.includes("_") ? (
        <span className="fh-code-name">
          {word.split("_").map((part, j) => (
            <Fragment key={j}>
              {j > 0 ? (
                <>
                  _<wbr />
                </>
              ) : null}
              {part}
            </Fragment>
          ))}
        </span>
      ) : (
        word
      )}
    </Fragment>
  ));
}
