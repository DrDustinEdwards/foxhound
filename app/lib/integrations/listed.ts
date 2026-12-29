/** Which tools merchants can add today. One in review at its store works at its own address for the reviewer, but no page
 *  offers it until its store has approved it: turning it on here adds its button and its guide. */
export const LISTED = {
  // Slack needs no review to be added from our own site, only to be in its Marketplace.
  slack: true,
  intercom: false,
  zendesk: false,
  zapier: false,
} as const satisfies Record<string, boolean>;
