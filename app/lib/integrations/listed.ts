/** Which tools merchants can add today. One in review at its store works at its own address for the reviewer, but no page
 *  offers it until its store has approved it: turning it on here adds its button and its guide. */
export const LISTED = {
  // Needs no review to be added from our own site: on once the app exists at Slack and its secrets are set.
  slack: false,
  intercom: false,
  zendesk: false,
  zapier: false,
} as const satisfies Record<string, boolean>;
