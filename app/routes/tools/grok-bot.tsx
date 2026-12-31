import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink, Link } from "capsomer/react/link";
import "capsomer/button.css";

import { Closing, H2 } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { ProductFAQ } from "~/components/product-sections-cap";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { PUBLIC_TOOLS, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolPageMeta } from "~/lib/tools/page-meta";

import type { Route } from "./+types/grok-bot";
import "~/products.css";
import "~/site-header.css";

const PATH = "/tools/grok-bot";
/** The published template (integrations/grok-bot/README.md). */
const GROK_BOT_URL = "https://x.ai/bot/vVIj2W_Xh-PpszNhNdhUl";
const TOOL = PUBLIC_TOOLS.find((tool) => tool.path === PATH)!;

export function meta({ loaderData }: Route.MetaArgs) {
  return toolPageMeta(loaderData, {
    title: TOOL.title,
    description:
      "A free bot for Grok Bot users. It says whether to fight a Stripe dispute, finds your proof, and writes the response.",
    path: PATH,
    image: {
      url: `${loaderData?.siteUrl ?? ""}/grok-bot-card.png`,
      width: 1200,
      height: 630,
      type: "image/png",
      alt: "Got a Stripe dispute? The bot says to fight it, found the customer's email, wrote the response, and set a reminder.",
    },
  });
}

export const loader = siteUrlLoader;

// Everything a new copy does (integrations/grok-bot/skill.md). The daily check of a Foxhound account joins it once the Foxhound plugin is in Grok Bot's store.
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
        text: "It gives you a day to send your response by. It can remind you the day before that and the day before the real deadline.",
      },
      {
        title: "A Written Response",
        text: "It writes a short response to paste into Stripe. It leaves a blank where it needs a fact from you.",
      },
      {
        title: "Your Risks",
        text: "It tells you the strongest reason you could still lose. On a small dispute, it adds up the Stripe fees and what you could lose.",
      },
      {
        title: "What to Do Today",
        text: "It tells you what else protects you now. That can mean stopping the subscription, holding another order, or filing a claim with the carrier.",
      },
      {
        title: "Inquiries",
        text: "An inquiry is not yet a dispute. It helps you answer one fast, before it turns into a dispute.",
      },
      {
        title: "Only the Truth",
        text: "It points out a date, an amount, or a tracking number that looks wrong. It refuses to write anything untrue to the bank.",
      },
    ],
  },
  {
    title: "Find the Proof",
    items: [
      {
        title: "Search Your Email",
        text: "Connect Gmail to Grok Bot. The bot looks for delivery notices, receipts, and messages from that customer.",
      },
      {
        title: "Build the File",
        text: "It puts your real screenshots and emails into one PDF for each kind of proof Stripe asks for. It never makes up a record.",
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
        text: "It warns you when many small declines look like someone testing stolen cards. It says how to stop them.",
      },
    ],
  },
  {
    title: "Stop the Next Dispute",
    items: [
      {
        title: "A Monday Email Check",
        text: "Say yes and it looks through your Gmail every Monday for customers waiting on a refund, a cancellation, or an answer. After the first check, it writes only when someone needs you.",
      },
      {
        title: "A Reply Ready to Send",
        text: "It writes the reply in your chat. It never sends, archives, labels, or deletes your email.",
      },
    ],
  },
  {
    title: "What to Say",
    items: [
      { title: "“I just got a dispute. Should I fight it?”", text: "It starts a case." },
      {
        title: "“A customer’s card was declined. What do I tell them?”",
        text: "It explains the decline and writes the note.",
      },
      {
        title: "“Look through my email for customers who might dispute a charge.”",
        text: "It runs the email check now.",
      },
      { title: "“What can you do?”", text: "It lists everything it does." },
      { title: "“Update yourself.”", text: "It loads the newest version into your copy." },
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
    answer: "No. The bot works without one.",
  },
  {
    question: "Can It Change Anything in Stripe?",
    answer:
      "No. It never writes in Stripe, moves money, or sends your response. You do that yourself.",
  },
  {
    question: "Who Can See What I Tell It?",
    answer:
      "Your copy runs in your own Grok Bot account. Foxhound does not receive your chats, your email, or your files. Grok Bot’s own privacy policy covers what it does with them.",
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
    Add to Grok Bot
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
        From a test with a made-up order and customer. The bot found the customer’s email in Gmail.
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
        subtext={
          <>
            Paste a dispute or a declined payment into Grok Bot. The bot tells you what to do and
            writes the response. It is free for Grok Bot users. If you do not have Grok Bot, write
            your response with the free{" "}
            <Link to="/tools/chargeback-rebuttal-letter">rebuttal letter tool</Link>.
          </>
        }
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
        title="Add It to Grok Bot"
        text="Foxhound is not made by Stripe or xAI."
        actions={ADD_TO_GROK}
      />
    </div>
  );
}

export const headers = () => publicPageHeaders();
