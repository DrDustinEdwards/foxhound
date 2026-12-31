import { type RouteConfig, index, layout, prefix, route } from "@react-router/dev/routes";

export default [
  layout("./layouts/marketing.tsx", [
    index("./routes/home.tsx"),
    route("pricing", "./routes/pricing.tsx"),
    route("products", "./routes/products/index.tsx"),
    ...prefix("product", [
      route("recovery", "./routes/products/recovery.tsx"),
      route("disputes", "./routes/products/disputes.tsx"),
      route("intelligence", "./routes/products/intelligence.tsx"),
    ]),
    ...prefix("decline-codes", [
      index("./routes/decline-codes/index.tsx"),
      route(":code", "./routes/decline-codes/code.tsx"),
    ]),
    ...prefix("tools", [
      index("./routes/tools/index.tsx"),
      route("statement-descriptor", "./routes/tools/statement-descriptor.tsx"),
      route("chargeback-rebuttal-letter", "./routes/tools/rebuttal-letter.tsx"),
      route("dispute-evidence-extension", "./routes/tools/evidence-extension.tsx"),
      route("grok-bot", "./routes/tools/grok-bot.tsx"),
      route("dunning-email-sequence", "./routes/tools/dunning-sequence.tsx"),
    ]),
    route("audit", "./routes/audit.tsx"),
    // Under the marketing shell, not the app shell: these serve a visitor with no account (/audit/results is a run held by a five-minute cookie).
    route("audit/connect", "./routes/audit/connect.tsx"),
    route("audit/callback", "./routes/audit/callback.ts"),
    route("audit/results", "./routes/audit/results.tsx"),
    route("marketing/generate-email-sample", "./routes/marketing/generate-email-sample.ts"),
    ...prefix("blog", [
      index("./routes/blog/index.tsx"),
      route("archive", "./routes/blog/archive.tsx"),
      route("tag/:tag", "./routes/blog/tag.tsx"),
      route(":slug", "./routes/blog/post.tsx"),
    ]),
    ...prefix("docs", [index("./routes/docs/index.tsx"), route(":slug", "./routes/docs/page.tsx")]),
    ...prefix("demos", [
      index("./routes/demos.tsx"),
      route(":product", "./routes/demos/product.ts"),
    ]),
    route("features", "./routes/features.tsx"),
    route("integrations", "./routes/integrations.tsx"),
    route("about", "./routes/about.tsx"),
    route("contact", "./routes/contact.tsx"),
    route("privacy", "./routes/privacy.tsx"),
    route("terms", "./routes/terms.tsx"),
    route("security", "./routes/security.tsx"),
    route("accessibility", "./routes/accessibility.tsx"),

    route("connect", "./routes/auth/connect.tsx"),
    // Where Stripe sends the browser after a person approves the Stripe App.
    route("stripe-app/installed", "./routes/stripe-app/installed.tsx"),
    // Where the Stripe app's Confirm sends the person who asked, to approve the link.
    route("stripe-app/authorize", "./routes/stripe-app/authorize.tsx"),

    // Builds the provider URL and CSRF state cookie. Google's callback is auth/google/callback below; Apple's is
    // Better Auth's own under api/auth.
    route("auth/:provider", "./routes/auth/social-start.ts"),

    // Unclaimed addresses: a 404 in this layout, never a redirect.
    route("*", "./routes/not-found.tsx"),
  ]),

  // Bare auth layout. The emailed sign-in link opens /sign-in/confirm, then lands on /passkey.
  layout("./layouts/auth.tsx", [
    route("login", "./routes/auth/login.tsx"),
    route("signup", "./routes/auth/signup.tsx"),
    route("passkey", "./routes/auth/passkey-offer.tsx"),
    // site-runtime's CONFIRM_PATH.
    route("sign-in/confirm", "./routes/auth/sign-in-confirm.tsx"),
    // Both email-change links' page (send-auth-email.ts).
    route("email/confirm", "./routes/auth/email-confirm.tsx"),
    route("invite/:token", "./routes/auth/invite.tsx"),
  ]),

  // The console is /console and each product's overview is /<product>/dashboard.
  layout("./layouts/app-shell.tsx", { id: "app-shell" }, [
    route("console", "./routes/app/dashboard.tsx"),
    // A new account's one page.
    route("setup", "./routes/app/setup.tsx"),
    // A link about one account, from outside the site.
    route("open", "./routes/app/open.tsx"),
    ...prefix("recovery", [
      route("dashboard", "./routes/app/recovery/index.tsx"),
      ...prefix("payments", [
        index("./routes/app/recovery/payments/index.tsx"),
        route("export.csv", "./routes/app/recovery/payments/export.ts"),
        route(":id", "./routes/app/recovery/payments/detail.tsx"),
      ]),
      route("sequence", "./routes/app/recovery/sequences.tsx"),
      route("winback", "./routes/app/recovery/winback.tsx"),
      route("expiring-cards", "./routes/app/recovery/expiring-cards.tsx"),
    ]),
    ...prefix("disputes", [
      route("dashboard", "./routes/app/disputes/index.tsx"),
      route(":id", "./routes/app/disputes/detail.tsx"),
      // One merchant evidence file, served after the account check.
      route(":id/files/:fileId", "./routes/app/disputes/file.ts"),
    ]),
    ...prefix("intelligence", [
      route("dashboard", "./routes/app/intelligence/index.tsx"),
      route("customers", "./routes/app/intelligence/customers.tsx"),
      route("customers/:id", "./routes/app/intelligence/customer.tsx"),
      route("recommendations", "./routes/app/intelligence/recommendations.tsx"),
      route("churn", "./routes/app/intelligence/churn.tsx"),
      route("reports", "./routes/app/intelligence/reports.tsx"),
    ]),
    ...prefix("billing", [
      index("./routes/app/billing/index.tsx"),
      route("invoices/:id", "./routes/app/billing/invoice.tsx"),
    ]),
    route("settings/integrations/:tool/:step?", "./routes/app/settings/integrations-connect.ts"),
    // Every entry below is a link on the settings hub.
    layout("./layouts/settings.tsx", [
      ...prefix("settings", [
        index("./routes/app/settings/hub.tsx"),
        route("stripe", "./routes/app/settings/stripe.tsx"),
        route("email", "./routes/app/settings/email.tsx"),
        route("brand-voice", "./routes/app/settings/brand-voice.tsx"),
        route("disputes", "./routes/app/settings/disputes.tsx"),
        route("audit", "./routes/app/settings/audit.tsx"),
        route("notifications", "./routes/app/settings/notifications.tsx"),
        route("team", "./routes/app/settings/team.tsx"),
        route("integrations", "./routes/app/settings/integrations.tsx"),
        route("api-keys", "./routes/app/settings/api-keys.tsx"),
        route("account", "./routes/app/settings/account.tsx"),
      ]),
    ]),
    // The router ranks the id segment apart from the live /audit/results above.
    ...prefix("audit", [
      route("dashboard", "./routes/app/audit/dashboard.tsx"),
      route("results/:id", "./routes/app/audit/run.tsx"),
    ]),
    route("help", "./routes/app/help.tsx"),
  ]),

  // Behind Access but outside the admin shell's person check: only a service token is answered.
  route("admin/access-drift", "./routes/access-drift.ts"),

  // A product's bare path goes to its dashboard.
  route("product/audit", "./routes/product-home.ts", { id: "audit-old-path" }),
  route("disputes", "./routes/product-home.ts", { id: "disputes-home" }),
  route("recovery", "./routes/product-home.ts", { id: "recovery-home" }),
  route("intelligence", "./routes/product-home.ts", { id: "intelligence-home" }),

  // Behind Cloudflare Access, with no merchant session or demo cookie. admin-shell.tsx's middleware verifies Access's
  // JWT and the admin roster (404 otherwise) before any admin loader runs.
  layout("./layouts/admin-shell.tsx", [
    ...prefix("admin", [
      index("./routes/admin/index.tsx"),
      ...prefix("merchants", [
        index("./routes/admin/merchants/index.tsx"),
        // Filters of the Merchants page, at their own addresses.
        route("paused", "./routes/admin/merchants/index.tsx", {
          id: "routes/admin/merchants/paused",
        }),
        route("billing-exempt", "./routes/admin/merchants/index.tsx", {
          id: "routes/admin/merchants/billing-exempt",
        }),
        route(":id", "./routes/admin/merchants/detail.tsx"),
      ]),
      route("users", "./routes/admin/users.tsx"),
      route("operations", "./routes/admin/operations.tsx"),
      route("brake", "./routes/admin/brake.tsx"),
      // The Platform group.
      ...prefix("platform", [
        route("crons", "./routes/admin/crons.tsx"),
        route("errors", "./routes/admin/errors.tsx"),
        route("webhooks", "./routes/admin/webhooks.tsx"),
        route("audit-log", "./routes/admin/audit-log.tsx"),
      ]),
      // No Blog page: Carrel writes posts.
      route("features", "./routes/admin/features.tsx"),
      route("staged", "./routes/admin/staged.tsx"),
      // View as merchant (read-only): POST starts a 30-minute view, Stop ends it.
      route("view-as", "./routes/admin/view-as.ts"),
      route("view-as/stop", "./routes/admin/view-as-stop.ts"),
    ]),
  ]),

  // No layout: one card, no site navigation.
  route("oauth/authorize", "./routes/oauth/authorize.tsx"),

  route("demo/exit", "./routes/demo/exit.ts"),

  route("u/:token", "./routes/utility/unsubscribe.tsx"),
  route("p/:token", "./routes/utility/card-update.tsx"),
  route("e/o/:token", "./routes/utility/engagement-open.ts"),
  route("e/c/:token", "./routes/utility/engagement-click.ts"),
  // The honeypot is shaped like its siblings: a scanner that could tell it apart would not fall in.
  route("e/h/:token", "./routes/utility/engagement-honeypot.ts"),

  route("webhooks/stripe", "./routes/webhooks/stripe.ts"),
  route("webhooks/stripe-platform", "./routes/webhooks/stripe-platform.ts"),
  route("webhooks/ses", "./routes/webhooks/ses.ts"),

  route("health", "./routes/health.ts"),

  route("sitemap.xml", "./routes/files/sitemap.ts"),
  route("llms.txt", "./routes/files/llms.ts"),
  route("llms-full.txt", "./routes/files/llms-full.ts"),
  route("grok-bot/skill.md", "./routes/files/grok-bot-skill.ts"),
  route("feed.rss", "./routes/files/feed.ts"),
  // Claude.ai probes both paths; one module, so each needs its own id.
  route(".well-known/oauth-authorization-server", "./routes/files/oauth-metadata.ts", {
    id: "oauth-metadata",
  }),
  route(".well-known/openid-configuration", "./routes/files/oauth-metadata.ts", {
    id: "oauth-metadata-openid",
  }),
  // RFC 9728 metadata for /mcp, at the bare path and at the /mcp suffix a client may try first.
  route(".well-known/oauth-protected-resource", "./routes/files/oauth-protected-resource.ts", {
    id: "oauth-protected-resource",
  }),
  route(".well-known/oauth-protected-resource/mcp", "./routes/files/oauth-protected-resource.ts", {
    id: "oauth-protected-resource-mcp",
  }),
  route("og/:params", "./routes/files/og.ts"),
  // Same module as the path form, so it needs its own id.
  route("og", "./routes/files/og.ts", { id: "og-query" }),
  route("line/:kind/:file", "./routes/files/line.ts"),
  // The blog's media library: an original, or one size for ?w=.
  route("media/*", "./routes/files/media.ts"),

  route("auth/google/callback", "./routes/auth/google-callback.ts"),

  // Better Auth's HTTP surface.
  route("api/auth/*", "./routes/api/auth.ts"),

  // Theme writes; the read side is lib/theme.server.ts.
  route("api/theme", "./routes/api/theme.ts"),

  // Active-account switch (the switcher's switchAccountUrl).
  route("api/account/switch", "./routes/api/account-switch.ts"),

  // Sets which demo business the visitor sees and writes nothing else.
  route("api/demo/switch-account", "./routes/api/demo-switch-account.ts"),

  // The OAuth provider's endpoints (lib/oauth/provider.server.ts, token.server.ts).
  route("api/oauth/token", "./routes/api/oauth-token.ts"),
  route("api/oauth/register", "./routes/api/oauth-register.ts"),
  route("api/oauth/revoke", "./routes/api/oauth-revoke.ts"),

  route("logout", "./routes/auth/logout.ts"),
] satisfies RouteConfig;
