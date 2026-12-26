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
