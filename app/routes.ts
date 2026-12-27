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
      route("dunning-email-sequence", "./routes/tools/dunning-sequence.tsx"),
    ]),
    route("audit", "./routes/audit.tsx"),
    // The anonymous audit pair and its live results page sit under the marketing shell, not the app shell, because each serves a visitor with no Foxhound account: /audit/connect is the consent screen, /audit/callback the OAuth return, /audit/results a run held by a five-minute cookie. The authenticated /audit/dashboard and /audit/results/:id stay under the app shell.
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
    route("about", "./routes/about.tsx"),
    route("contact", "./routes/contact.tsx"),
    route("privacy", "./routes/privacy.tsx"),
    route("terms", "./routes/terms.tsx"),
    route("security", "./routes/security.tsx"),
    route("accessibility", "./routes/accessibility.tsx"),

    route("connect", "./routes/auth/connect.tsx"),
    // Where Stripe sends the browser after a person approves the Stripe App (app/routes/stripe-app/installed.tsx).
    route("stripe-app/installed", "./routes/stripe-app/installed.tsx"),
    // Where the Stripe app's Confirm sends the person who asked, to approve the link (app/routes/stripe-app/authorize.tsx).
    route("stripe-app/authorize", "./routes/stripe-app/authorize.tsx"),

    // Google or Apple start (POST /auth/google, /auth/apple): builds the
    // provider URL + CSRF state cookie. Google's callback is the resource route
    // auth/google/callback below; Apple's is Better Auth's own under api/auth.
    route("auth/:provider", "./routes/auth/social-start.ts"),

    // Any address nothing else claims: a 404 inside this layout's header and
    // footer, never a redirect (routes/not-found.tsx).
    route("*", "./routes/not-found.tsx"),
  ]),

  // The sign-in pages: a bare auth layout, no site navigation, the footer's auth variant. The emailed sign-in link opens /sign-in/confirm, then lands on /passkey (site-runtime ./sign-in).
  layout("./layouts/auth.tsx", [
    route("login", "./routes/auth/login.tsx"),
    route("signup", "./routes/auth/signup.tsx"),
    route("passkey", "./routes/auth/passkey-offer.tsx"),
    // The emailed sign-in link's page (site-runtime's CONFIRM_PATH).
    route("sign-in/confirm", "./routes/auth/sign-in-confirm.tsx"),
    // Both email-change links' page (send-auth-email.ts).
    route("email/confirm", "./routes/auth/email-confirm.tsx"),
    route("invite/:token", "./routes/auth/invite.tsx"),
  ]),

  // The console is /console and each product's overview is /<product>/dashboard.
  layout("./layouts/app-shell.tsx", { id: "app-shell" }, [
    route("console", "./routes/app/dashboard.tsx"),
    // A new account's one page: what Foxhound found, the email customers get, and the button that starts recovery.
    route("setup", "./routes/app/setup.tsx"),
    // A link about one account, from outside the site (app/lib/nav/open-path.ts).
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
    // The settings hub plus a sub-nav layout; every entry below is a link on that hub.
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
        route("api-keys", "./routes/app/settings/api-keys.tsx"),
        route("account", "./routes/app/settings/account.tsx"),
      ]),
    ]),
    // The audit's authenticated surfaces live under the app shell, where a signed-in merchant's own data belongs; the router ranks the id segment apart from the live /audit/results above.
    ...prefix("audit", [
      route("dashboard", "./routes/app/audit/dashboard.tsx"),
      route("results/:id", "./routes/app/audit/run.tsx"),
    ]),
    route("help", "./routes/app/help.tsx"),
  ]),

  // The hashed admin list for the access-drift job: behind Access, answered
  // only to a service token, so outside the admin shell's person check.
  route("admin/access-drift", "./routes/access-drift.ts"),

  // A product's bare path goes to its dashboard (routes/product-home.ts).
  route("product/audit", "./routes/product-home.ts", { id: "audit-old-path" }),
  route("disputes", "./routes/product-home.ts", { id: "disputes-home" }),
  route("recovery", "./routes/product-home.ts", { id: "recovery-home" }),
  route("intelligence", "./routes/product-home.ts", { id: "intelligence-home" }),

  // Admin: its own layout, Capsomer's AdminShell, behind Cloudflare Access, not the app shell (no merchant
  // session, account or demo cookie). admin-shell.tsx's middleware verifies Access's JWT and the ADMIN_EMAIL and
  // CO_OWNER_EMAILS roster (404 otherwise) before any admin loader runs.
  layout("./layouts/admin-shell.tsx", [
    ...prefix("admin", [
      index("./routes/admin/index.tsx"),
      ...prefix("merchants", [
        index("./routes/admin/merchants/index.tsx"),
        // The Paused and Billing exempt lists: filters of the Merchants page, the same module at their own addresses.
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
      // The Platform group: crons, errors, webhooks and the audit log live under /admin/platform.
      ...prefix("platform", [
        route("crons", "./routes/admin/crons.tsx"),
        route("errors", "./routes/admin/errors.tsx"),
        route("webhooks", "./routes/admin/webhooks.tsx"),
        route("audit-log", "./routes/admin/audit-log.tsx"),
      ]),
      // No Blog page: Carrel writes posts through its site adapter (app/lib/carrel/adapter.server.ts).
      route("features", "./routes/admin/features.tsx"),
      route("staged", "./routes/admin/staged.tsx"),
      // View as merchant (read-only): POST starts a 30-minute view and lands in the merchant's app; Stop, linked from the app's banner, ends it. Both behind Access like every /admin route.
      route("view-as", "./routes/admin/view-as.ts"),
      route("view-as/stop", "./routes/admin/view-as-stop.ts"),
    ]),
  ]),

  // The OAuth consent page. No layout: one card, no site navigation.
  route("oauth/authorize", "./routes/oauth/authorize.tsx"),

  route("demo/exit", "./routes/demo/exit.ts"),

  route("u/:token", "./routes/utility/unsubscribe.tsx"),
  route("p/:token", "./routes/utility/card-update.tsx"),
  route("e/o/:token", "./routes/utility/engagement-open.ts"),
  route("e/c/:token", "./routes/utility/engagement-click.ts"),
  // The honeypot. Shaped like its siblings on purpose: a
  // scanner that could tell the trap from the real link would not fall in it.
  route("e/h/:token", "./routes/utility/engagement-honeypot.ts"),

  route("webhooks/stripe", "./routes/webhooks/stripe.ts"),
  route("webhooks/stripe-platform", "./routes/webhooks/stripe-platform.ts"),
  route("webhooks/ses", "./routes/webhooks/ses.ts"),

  route("health", "./routes/health.ts"),

  route("sitemap.xml", "./routes/files/sitemap.ts"),
  route("llms.txt", "./routes/files/llms.ts"),
  route("llms-full.txt", "./routes/files/llms-full.ts"),
  route("feed.rss", "./routes/files/feed.ts"),
  // OAuth discovery: both paths go to one handler because Claude.ai probes both; one module here, so each path needs its own id.
  route(".well-known/oauth-authorization-server", "./routes/files/oauth-metadata.ts", {
    id: "oauth-metadata",
  }),
  route(".well-known/openid-configuration", "./routes/files/oauth-metadata.ts", {
    id: "oauth-metadata-openid",
  }),
  // RFC 9728 metadata for /mcp, which every /mcp 401 points at, at the
  // bare path and at the /mcp suffix a client may try first.
  route(".well-known/oauth-protected-resource", "./routes/files/oauth-protected-resource.ts", {
    id: "oauth-protected-resource",
  }),
  route(".well-known/oauth-protected-resource/mcp", "./routes/files/oauth-protected-resource.ts", {
    id: "oauth-protected-resource-mcp",
  }),
  route("og/:params", "./routes/files/og.ts"),
  // The card URL, /og?type=blog&title=...&description=.... Same module as the path form, so it needs its own id.
  route("og", "./routes/files/og.ts", { id: "og-query" }),
  // The blog's media library (Carrel uploads): an original, or one size for ?w=.
  route("media/*", "./routes/files/media.ts"),

  route("auth/google/callback", "./routes/auth/google-callback.ts"),

  // Better Auth's HTTP surface (sign-in, sign-out, verification, OAuth callbacks).
  route("api/auth/*", "./routes/api/auth.ts"),

  // Theme persistence. Action-only resource route; the read side
  // is resolveThemeForRequest in lib/theme.server.ts.
  route("api/theme", "./routes/api/theme.ts"),

  // Active-account switch: action-only resource route, passed to the switcher as switchAccountUrl.
  route("api/account/switch", "./routes/api/account-switch.ts"),

  // Demo business switch: action-only; sets which demo business the visitor sees and writes nothing else.
  route("api/demo/switch-account", "./routes/api/demo-switch-account.ts"),

  // The OAuth provider's three endpoints. Action-only resource routes; the work is in app/lib/oauth/provider.server.ts (registration) and token.server.ts (token exchange, revocation).
  route("api/oauth/token", "./routes/api/oauth-token.ts"),
  route("api/oauth/register", "./routes/api/oauth-register.ts"),
  route("api/oauth/revoke", "./routes/api/oauth-revoke.ts"),

  route("logout", "./routes/auth/logout.ts"),
] satisfies RouteConfig;
