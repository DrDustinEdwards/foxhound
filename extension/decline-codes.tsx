import { useState } from "react";
import { CopyButton } from "capsomer/react/copy";
import { Disclosure } from "capsomer/react/disclosure";
import { SearchField } from "capsomer/react/field";
import { CodeText } from "~/components/code-text";
import { CATEGORY_LABEL, declineCodePath, listDeclineCodeViews } from "~/lib/decline-codes/codes";
import type { DeclineCodeView } from "~/lib/decline-codes/codes";
import { DECLINE_CONTENT } from "~/lib/decline-codes/content";
import {
  declineQueryMatches,
  declineSearchHaystack,
  declineSearchStatus,
} from "~/lib/tools/decline-search";
import { dunningSequence } from "~/lib/tools/dunning-sequence";

const CODES = listDeclineCodeViews();

/** The email Foxhound would send first. None for a duplicate, which needs no new card. */
function replyFor({ code, category }: DeclineCodeView): string | null {
  if (code === "duplicate_transaction") return null;
  // A mistyped date is in the expired category too, and that email says the card has expired.
  const mistyped = category === "expired" && code !== "expired_card";
  const { emails } = dunningSequence({
    company: "",
    tone: "plain",
    category: mistyped ? "unknown" : category,
  });
  return emails[0]?.body ?? null;
}

function DeclineCode({ view, alone }: { view: DeclineCodeView; alone: boolean }) {
  const { meaning, howToFix } = DECLINE_CONTENT[view.code]!;
  const reply = replyFor(view);
  return (
    <Disclosure summary={view.displayName} defaultOpen={alone}>
      <div className="cap-stack" data-gap="3">
        <code className="fx-quiet">{view.code}</code>
        <p>
          <CodeText text={meaning} />
        </p>
        <h2 className="fx-subhead">Can a retry fix it?</h2>
        <p>
          <CodeText text={howToFix} />
        </p>
        {reply ? (
          <>
            <h2 className="fx-subhead">Reply to the customer</h2>
            {view.category === "fraud" ? (
              <p className="fx-quiet">Do not tell the customer the reason for this decline.</p>
            ) : null}
            <pre className="fx-reply">{reply}</pre>
            <div>
              <CopyButton size="sm" variant="default" text={reply}>
                Copy reply
              </CopyButton>
            </div>
          </>
        ) : null}
        <p className="fx-quiet">
          <a
            href={`https://foxhoundapp.com${declineCodePath(view.code)}`}
            target="_blank"
            rel="noreferrer"
          >
            More about this code
          </a>
        </p>
      </div>
    </Disclosure>
  );
}

/** What each Stripe decline code means, what to do, and what to tell the customer. */
export function DeclineCodes() {
  const [query, setQuery] = useState("");
  const found = CODES.filter((view) =>
    declineQueryMatches(
      declineSearchHaystack({ ...view, category: CATEGORY_LABEL[view.category] }),
      query,
    ),
  );
  const alone = found.length === 1;
  return (
    <>
      <SearchField
        label="Decline code"
        help="Type the code or the words Stripe shows."
        value={query}
        onChange={setQuery}
      />
      <p role="status" className="fx-quiet">
        {declineSearchStatus(query, found.length, CODES.length)}
      </p>
      <div>
        {found.map((view) => (
          <DeclineCode key={`${view.code} ${alone}`} view={view} alone={alone} />
        ))}
      </div>
    </>
  );
}
