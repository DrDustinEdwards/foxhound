/** Which tools merchants can add today. One in review at its store works at its own address for the reviewer, but no page
 *  offers it until its store has approved it: turning it on here adds its button and its guide. */
export const LISTED = {
  // Slack reviews only its marketplace listing, not an app added from our own site.
  slack: true,
  intercom: false,
  zendesk: false,
  zapier: false,
} as const satisfies Record<string, boolean>;
