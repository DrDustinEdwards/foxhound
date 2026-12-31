import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink, Link } from "capsomer/react/link";
import "capsomer/button.css";

import { Closing, H2 } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { ProductFAQ } from "~/components/product-sections-cap";
import { GROK_BOT_URL } from "~/lib/constants";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { PUBLIC_TOOLS, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolPageMeta } from "~/lib/tools/page-meta";

import type { Route } from "./+types/grok-bot";
import "~/products.css";
import "~/site-header.css";

const PATH = "/tools/grok-bot";
const TOOL = PUBLIC_TOOLS.find((tool) => tool.path === PATH)!;

export function meta({ loaderData }: Route.MetaArgs) {
  return toolPageMeta(loaderData, {
    title: TOOL.title,
    description:
      "A free Grok bot for Stripe disputes and declined cards. It says whether to fight, finds your proof, and writes the response.",
    path: PATH,
  });
}

export const loader = siteUrlLoader;

// Everything the bot does. It must match integrations/grok-bot/skill.md.
const SECTIONS: { title: string; items: { title: string; text: string }[] }[] = [
  {
    title: "Answer a Dispute",
    items: [
      {
        title: "Fight or Accept",
        text: "Paste the email from Stripe, send a screenshot, or say what happened. You get a straight answer first.",
      },
      {
        title: "Your Deadline",
        text: "It gives you a day to send your response by. It can remind you before that day and before the real deadline.",
      },
      {
        title: "A Written Response",
        text: "It writes a short response to paste into Stripe. It leaves a blank where it needs a fact from you.",
      },
      {
        title: "Your Risks",
        text: "It tells you the strongest reason you could still lose. It also tells you what the dispute could cost.",
      },
    ],
  },
  {
    title: "Find the Proof",
    items: [
      {
        title: "Search Your Email",
        text: "Connect Gmail or Google Drive to Grok. The bot looks for delivery notices, receipts, and messages from that customer.",
      },
      {
        title: "Build the File",
        text: "It puts your real screenshots and emails in a PDF for Stripe. It never makes up a record.",
      },
      {
        title: "Know What Is Missing",
        text: "It lists the proof that fits the reason for the dispute. It asks for what you still need.",
      },
    ],
  },
  {
    title: "Fix a Declined Card",
    items: [
      {
        title: "What the Decline Means",
        text: "It explains the code in plain words. It says whether the same card can work.",
      },
      {
        title: "A Note to Your Customer",
        text: "It writes a short, friendly message. You send it.",
      },
      {
        title: "Stolen Card Tests",
        text: "It warns you when many small declines look like someone testing stolen cards.",
      },
    ],
  },
  {
    title: "Stop the Next Dispute",
    items: [
      {
        title: "A Monday Email Check",
        text: "It looks for customers waiting on a refund, a cancellation, or an answer. It writes to you only when someone needs you.",
      },
      {
        title: "A Reply Ready to Send",
        text: "It writes the first reply for you. It never sends, moves, or deletes your email.",
      },
    ],
  },
  {
    title: "Use It With Foxhound",
    items: [
      {
        title: "A Daily Check",
        text: "Connect your Foxhound account. The bot checks your disputes and failed payments every morning and stays quiet when nothing needs you.",
      },
      {
        title: "What Came Back",
        text: "On Mondays it tells you what Foxhound has recovered so far that month.",
      },
    ],
  },
  {
    title: "What to Say",
    items: [
      { title: "“I just got a dispute. Should I fight it?”", text: "Starts a case." },
      {
        title: "“A customer’s card was declined. What do I tell them?”",
        text: "Explains the decline and writes the note.",
      },
      {
        title: "“Look through my email for customers who might dispute a charge.”",
        text: "Runs the email check now.",
      },
      { title: "“What can you do?”", text: "Lists everything the bot does." },
      { title: "“Update yourself.”", text: "Loads the newest version into your copy." },
    ],
  },
];

const FAQS = [
  {
    question: "What Does It Cost?",
    answer: "The bot is free. The Grok Bot app needs its own paid plan.",
  },
  {
    question: "Do I Need a Foxhound Account?",
    answer: "No. You need one only for the daily check of your Foxhound disputes and payments.",
  },
  {
    question: "Can It Change Anything in Stripe?",
    answer:
      "No. It never writes in Stripe, moves money, or sends your response. You do that yourself.",
  },
  {
    question: "Who Can See What I Tell It?",
    answer:
      "Your copy runs in your own Grok account. Foxhound does not receive your chats, your email, or your files. What Grok does with them is covered by its own privacy policy.",
  },
  {
    question: "Can It Be Wrong?",
    answer:
      "Yes. Check every date and amount before you send a response. The customer’s bank makes the decision. The bot is not a lawyer.",
  },
  {
    question: "Where Do I Get Help?",
    answer: (
      <p>
        <Link to="/contact">Contact us</Link>. Tell us what you asked and what the bot said.
      </p>
    ),
  },
];

const ADD_TO_GROK = (
  <ButtonLink href={GROK_BOT_URL} away variant="primary" size="lg">
    Add to Grok
  </ButtonLink>
);

/** The bot's own answer in a test on a made-up order. */
function Example() {
  return (
    <figure className="fh-bot-chat">
      <p className="fh-bot-owner fh-body">
        I just got a dispute. Tom Weller, $89 for a ceramic lamp, order FT-2291, says it never
        arrived. Stripe says respond by January 12.
      </p>
      <div className="fh-bot-reply fh-body fh-relaxed">
        <p className="fh-medium">Fight it.</p>
        <p>
          On [order date], the customer placed Order FT-2291 for a ceramic lamp totaling $89.00,
          shipped to [checkout address]. It shipped via [carrier], tracking [number], and was
          delivered on [delivery date]. On December 30, 2026, the customer emailed us from [checkout
          email]: “Order FT-2291 came today. The ceramic lamp looks great in the hallway, thank you
          for packing it so well.” (attached). The customer confirmed receipt in writing, so the
          claim that it never arrived is incorrect.
        </p>
        <p>The tracking number and delivery date are the blanks that matter most.</p>
      </div>
      <figcaption className="fh-small fh-quiet">
        Part of the bot’s answer in a test. The order and the customer are made up. It found the
        customer’s email in Gmail.
      </figcaption>
    </figure>
  );
}

export default function GrokBotPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        trail={[{ label: "Tools", href: TOOLS_PATH }, { label: TOOL.heading }]}
        title={TOOL.title}
        subtext="Paste a dispute or a declined payment. The bot tells you what to do and writes it for you. It is free."
        aside={ADD_TO_GROK}
      />
      <section className="fh-product-band-2">
        <div className="fh-mk-wrap">
          <Example />
        </div>
      </section>
      {SECTIONS.map((section) => (
        <section key={section.title} className="fh-product-band-2">
          <div className="fh-mk-wrap fh-questions-row">
            <h2 className={H2}>{section.title}</h2>
            <dl className="fh-bot-list">
              {section.items.map((item) => (
                <div key={item.title}>
                  <dt className="fh-body fh-medium fh-text">{item.title}</dt>
                  <dd className="fh-copy fh-relaxed fh-soft">{item.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      ))}
      <ProductFAQ name="grok-bot-faq" faqs={FAQS} />
      <Closing
        title="Add the Bot to Grok"
        text="Foxhound is not made by Stripe or xAI. Grok is a trademark of xAI."
        actions={ADD_TO_GROK}
      />
    </div>
  );
}

export const headers = () => publicPageHeaders();
