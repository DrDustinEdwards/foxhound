import { PRIVATE_PAGE_HEADERS } from "@dustinedwards/site-runtime/edge-cache";
import { Banner } from "capsomer/react/banner";
import { ButtonLink } from "capsomer/react/link";
import {
  Outlet,
  useLocation,
  useMatches,
  useNavigate,
  useNavigation,
  useRouteLoaderData,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import {
  Icon,
  iconArrowLeft,
  iconCalendarClock,
  iconCard,
  iconDocument,
  iconIdea,
  iconListOrdered,
  iconOverview,
  iconPeople,
  iconReceipt,
  iconReset,
  iconScale,
  iconSettings,
  iconStats,
  iconTrendingDown,
  iconUndo,
} from "capsomer/react/icons";
import { AdminShell, type AdminEntry } from "capsomer/react/admin-shell";
import { initials } from "capsomer/behavior/avatar";
import { SiteHeader, type HeaderSwitcher } from "capsomer/react/site-header";
import { ErrorPage } from "capsomer/react/error-page";
import { ModeBanner } from "capsomer/react/mode-banner";
import { shouldShowRouteSplash } from "capsomer/behavior/route-splash";
import { RouteSplash } from "capsomer/react/route-splash";
import "capsomer/admin-shell.css";
import "capsomer/banner.css";
import "capsomer/mode-banner.css";
import "capsomer/button.css";
import "capsomer/route-splash.css";
import "capsomer/time.css";
import "~/app-pages.css";
import "~/app-console.css";
import "~/app-audit-disputes.css";
import "~/app-intelligence.css";
import "~/app-recovery.css";

import { Footer } from "~/components/footer";
import { SETTINGS_NAV_GROUPS } from "~/components/settings-sidebar";
import {
  ACCOUNT_SWITCH_URL,
  businessSwitcher,
  DEMO_ACCOUNT_SWITCH_URL,
} from "~/components/nav/account-switcher";
import {
  businessRows,
  currentRow,
  isOn,
  renderHeaderLink,
  THEME_PREF_KEY,
  themeMemory,
} from "~/components/site-header";
import { headerLogo } from "~/components/header-logo";
import { isSplashPath } from "~/lib/navigation/route-splash";
import { pagePathname } from "~/lib/nav/paths";
import { appShellMiddleware } from "~/lib/auth/guards";
import { refuseCrossSite } from "@dustinedwards/site-runtime/origin";
import { IMPERSONATION_STOP_PATH } from "~/lib/admin/impersonation.server";
import { authContext } from "~/lib/auth/context";
import { adminPageName as routePageName } from "~/lib/admin/page";
import { getDb } from "~/db";
import { readOverdueInvoice } from "~/lib/billing/overdue";
import { readRecoverySwitch } from "~/lib/settings/queries.server";
import { SETUP_PATH } from "~/lib/nav/paths";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { errorDetails } from "~/lib/errors/boundary-message";
import { resolveNavContext } from "~/lib/nav/context";
import { listSwitcherAccounts } from "~/lib/nav/accounts.server";
import {
  PLATFORM_LINKS,
  PRODUCT_MANIFEST,
  PRODUCT_ORDER,
  type ProductKey,
  type ProductNavLink,
} from "~/lib/nav/manifest";
import { resolveThemeForRequest } from "~/lib/theme.server";
import { useReadAt } from "~/lib/use-read-at";

import { noindexHeader } from "~/lib/seo/noindex";

import type { loader as rootLoader } from "~/root";

import type { Route } from "./+types/app-shell";

// Server guard for the entire authenticated tree (session + account required). ONLY THIS ORIGIN MAY WRITE, as in admin-shell.tsx: every merchant action under this shell, page or resource route, gets site-runtime's shared check before any session work.
const sameOriginWrites: Route.MiddlewareFunction = ({ request }, next) => {
  const refused = refuseCrossSite(request);
  if (refused) throw refused;
  return next();
};

// Hydrates: this page has client logic (root.tsx renders <Scripts/> only for a route that says so).
export const handle = { hydrate: true, privatePage: true };

// Drawn for one reader and kept out of Web Analytics (site-runtime PRIVATE_PAGE_HEADERS); the children inherit it.
export const headers = () => PRIVATE_PAGE_HEADERS;

export const middleware: Route.MiddlewareFunction[] = [
  noindexHeader,
  sameOriginWrites,
  appShellMiddleware,
];

// This layout's own route match never changes on a same-shell navigation (no params, no path segment of its own), so React Router's default revalidation skips its loader when only a child route changes, even though the loader's result (nav.activeProductKey) depends on the pathname. Without this, the switcher and primary links go stale on every client-side nav between products.
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  return currentUrl.pathname !== nextUrl.pathname || defaultShouldRevalidate;
}

// The three-level nav model (product switcher, contextual primary links, utility cluster) is rendered once here, with ZERO extra DB queries in the nav components: resolveNavContext and listSwitcherAccounts run ONCE here and the components only read their props. No admin-bypass hack: the real role guard governs /admin visibility.
// `auth.memberships` comes off the chokepoint; the stripe_connections lookup that turns it into switcher rows happens here, in the nav's own loader, never in resolveAccount.
export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const auth = context.get(authContext);
  const db = getDb(env);
  // A client navigation requests "<pathname>.data"; without the strip the switcher and primary links go stale.
  const pathname = pagePathname(new URL(request.url).pathname);
  const nav = resolveNavContext(pathname);

  const [accounts, theme, overdueInvoice, recovery] = await Promise.all([
    listSwitcherAccounts(db, auth.memberships),
    resolveThemeForRequest(env, request, context),
    auth.isDemo ? null : readOverdueInvoice(db, auth.activeAccountId, new Date()),
    auth.isDemo ? null : readRecoverySwitch(db, auth.activeAccountId),
  ]);

  return {
    accountName: auth.membership.accountName,
    accounts,
    activeAccountId: auth.activeAccountId,
    email: auth.email,
    isAdmin: auth.isAdmin,
    isDemo: auth.isDemo,
    demoSignedIn: auth.demoSignedIn,
    // An admin's read-only "View as merchant": the banner and its Stop.
    viewingAs: auth.viewingAs ? { stopHref: IMPERSONATION_STOP_PATH } : null,
    // An unpaid Foxhound bill past its due date: new work has stopped, so every page says so.
    overdueInvoice,
    // Said on every page but the one that turns it on.
    recoveryOff: recovery !== null && recovery.off && pathname !== SETUP_PATH,
    theme,
    nav,
    userName: auth.userName,
    // When this page's data was read, for the page bar's "Updated ..." line.
    readAt: Date.now(),
  };
}

// The merchant app on Capsomer's dashboard shell (AdminShell's user variant), under the same site header as the public site. The shell takes Foxhound's own neutrals (.fh-cap, app.css), so only the accents are amber, and every page keeps its own column.

const ICONS: Record<string, string> = {
  "/console": iconOverview,
  "/recovery/dashboard": iconReset,
  "/recovery/payments": iconCard,
  "/recovery/sequence": iconListOrdered,
  "/recovery/winback": iconUndo,
  "/recovery/expiring-cards": iconCalendarClock,
  "/disputes/dashboard": iconScale,
  "/intelligence/dashboard": iconStats,
  "/intelligence/customers": iconPeople,
  "/intelligence/recommendations": iconIdea,
  "/intelligence/churn": iconTrendingDown,
  "/intelligence/reports": iconDocument,
  "/settings": iconSettings,
  "/billing": iconReceipt,
};

function icon(href: string) {
  return <Icon d={ICONS[href] ?? iconOverview} className="cap-admin-icon" />;
}

// A product's pages, or the product itself when it has one page.
function productPages(key: ProductKey): ProductNavLink[] {
  const product = PRODUCT_MANIFEST[key];
  return product.links.length > 0 ? product.links : [{ label: "Overview", to: product.href }];
}

export default function AppLayout({ loaderData }: Route.ComponentProps) {
  const {
    accountName,
    accounts,
    activeAccountId,
    email,
    isAdmin,
    isDemo,
    demoSignedIn,
    viewingAs,
    overdueInvoice,
    recoveryOff,
    theme,
    nav,
    userName,
  } = loaderData;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const readAt = useReadAt(loaderData.readAt);
  const activeProduct = PRODUCT_MANIFEST[nav.activeProductKey];
  // Capsomer decides when to show the loading state (never during the revalidation after a post), and the app names the paths.
  const splash = shouldShowRouteSplash(useNavigation(), isSplashPath);

  // The menu: the product you are in and its pages; on a settings page, the settings list under a row back to the product. On another platform page (billing, help) the product is the last one you visited, as the switcher already says.
  const pages = productPages(nav.activeProductKey);
  // A one-page product (Disputes) marks its one row on every page under it.
  const currentPage = nav.isPlatformPage
    ? undefined
    : (currentRow(pathname, pages) ?? (pages.length === 1 ? pages[0] : undefined));
  const inSettings = isOn(pathname, "/settings");
  const menu: AdminEntry[] = inSettings
    ? [
        {
          id: "back",
          label: `Back to ${activeProduct.label}`,
          href: activeProduct.href,
          icon: <Icon d={iconArrowLeft} className="cap-admin-icon" />,
          group: "Settings",
        },
        {
          id: "/settings",
          label: "Overview",
          href: "/settings",
          icon: <Icon d={iconOverview} className="cap-admin-icon" />,
          group: "Settings",
          current: pathname === "/settings",
        },
        ...SETTINGS_NAV_GROUPS.flatMap((g) =>
          g.items.map(({ to, label, icon: name }) => ({
            id: to,
            label,
            href: to,
            group: g.label,
            icon: <Icon d={name} className="cap-admin-icon" />,
            current: isOn(pathname, to),
          })),
        ),
      ]
    : pages.map((l) => ({
        id: l.to,
        label: l.label,
        href: l.to,
        group: activeProduct.label,
        icon: icon(l.to),
        current: l === currentPage,
      }));

  // The page bar's name: the page you are on, said once. A page that sits under
  // a menu row without being that row's page (one dispute, under Disputes)
  // names itself in its route's handle.page.
  const platformPage = currentRow(pathname, PLATFORM_LINKS);
  const pageName =
    routePageName(useMatches()) ??
    (currentPage
      ? currentPage.label === "Overview"
        ? `${activeProduct.label} Overview`
        : currentPage.label
      : nav.isPlatformPage
        ? (platformPage?.label ?? "Foxhound")
        : activeProduct.label);

  // The phone's bottom bar: every product then Billing and Settings, up to Capsomer's five.
  const tabLinks: Array<ProductNavLink & { product?: ProductKey }> = [
    ...PRODUCT_ORDER.map((key) => ({
      label: PRODUCT_MANIFEST[key].label,
      to: PRODUCT_MANIFEST[key].href,
      product: key,
    })),
    ...["Billing", "Settings"].flatMap((label) => PLATFORM_LINKS.filter((l) => l.label === label)),
  ];
  // A product's tab goes to its dashboard (/recovery/dashboard) but stands for every page of the product, so it is matched on the product the page belongs to, not on its own href.
  const currentTab = nav.isPlatformPage
    ? currentRow(
        pathname,
        tabLinks.filter((l) => !l.product),
      )
    : tabLinks.find((l) => l.product === nav.activeProductKey);
  const tabs: AdminEntry[] = (
    tabLinks.length > 5 ? tabLinks.filter((l) => l.label !== "Billing") : tabLinks
  ).map((l) => ({
    id: `tab-${l.to}`,
    label: l.label,
    href: l.to,
    icon: icon(l.to),
    current: l === currentTab,
  }));

  // The switchers: the business, then the product. In the demo the business switcher lists the demo businesses and posts to /api/demo/switch-account.
  const business =
    accounts.length > 0
      ? businessSwitcher(
          accounts,
          activeAccountId,
          isDemo ? DEMO_ACCOUNT_SWITCH_URL : ACCOUNT_SWITCH_URL,
        )
      : null;
  const products: HeaderSwitcher = {
    id: "products",
    label: activeProduct.label,
    name: `Product: ${activeProduct.label}`,
    sheetLabel: "Products",
    groups: [
      {
        label: "Products",
        links: PRODUCT_ORDER.map((key) => ({
          id: key,
          label: PRODUCT_MANIFEST[key].label,
          href: PRODUCT_MANIFEST[key].href,
          current: key === nav.activeProductKey,
        })),
      },
    ],
  };

  const accountRows = businessRows(true);
  const currentAccountRow = currentRow(pathname, accountRows);

  return (
    <div className="fh-cap fh-app" data-cap-site="foxhound" data-family="amber">
      <AdminShell
        variant="user"
        // The app's name, for the logo and the phone sheet's heading; the browser title stays each route's own meta title.
        title="Foxhound"
        documentTitle={false}
        nav={menu}
        navLabel={activeProduct.label}
        tabs={tabs}
        page={pageName}
        prefKey="foxhound-app"
        logo={headerLogo()}
        band="dark"
        switchers={business ? [business, products] : [products]}
        themePrefKey={THEME_PREF_KEY}
        // The demo saves nothing to an account, so a choice made in it goes to the cookie.
        {...themeMemory(isDemo ? "cookie" : "account", theme)}
        renderLink={renderHeaderLink}
        updated={{ at: readAt }}
        status={
          <>
            <span className="fh-app-page-name">{pageName}</span>
            {isDemo ? (
              <span className="fh-demo-badge fh-mono fh-tiny fh-semibold fh-brand fh-caps">
                Demo
              </span>
            ) : null}
          </>
        }
        onHelp={() => void navigate("/help")}
        account={{
          name: userName || email,
          initials: initials(userName, email),
          email: userName ? email : undefined,
          appLabel: accountName ?? email,
          appLinks: [
            ...accountRows.map((l) => ({
              label: l.label,
              href: l.to,
              current: l === currentAccountRow,
            })),
            ...(isAdmin ? [{ label: "Admin", href: "/admin" }] : []),
          ],
          // A plain form post, so sign-out works before the page hydrates.
          signOutAction: "/logout",
        }}
      >
        {isDemo ? (
          <ModeBanner
            mode="demo"
            signedIn={demoSignedIn}
            actions={
              <>
                {demoSignedIn ? null : (
                  <ButtonLink href="/signup" variant="primary" size="sm">
                    Connect Stripe
                  </ButtonLink>
                )}
                <ButtonLink href="/demo/exit" size="sm">
                  {demoSignedIn ? "Exit demo, return to your account" : "Exit demo"}
                </ButtonLink>
              </>
            }
          />
        ) : null}
        {viewingAs ? (
          <ModeBanner
            mode="view-as"
            who={accountName ?? "this merchant"}
            stopHref={viewingAs.stopHref}
          />
        ) : null}
        {/* Exactly one <main> on every app page: the shell's own (#cap-main, the skip link's target). The splash replaces only the page, so the header, menu and footer stay put. */}
        <div className="fh-app-page">
          {overdueInvoice ? (
            <div className="fh-bill-notice">
              <Banner
                tone="crit"
                title="Your Foxhound bill is overdue"
                body="New recoveries and dispute work have stopped. They restart when the bill is paid."
                actions={
                  <ButtonLink
                    href={overdueInvoice.payUrl ?? "/billing"}
                    variant="primary"
                    size="sm"
                  >
                    Pay bill
                  </ButtonLink>
                }
              />
            </div>
          ) : null}
          {recoveryOff ? (
            <div className="fh-bill-notice">
              <Banner
                tone="warn"
                title="Recovery is off"
                body="No customer is emailed and no card is retried."
                actions={
                  <ButtonLink to={SETUP_PATH} variant="primary" size="sm">
                    Set up recovery
                  </ButtonLink>
                }
              />
            </div>
          ) : null}
          {splash ? <RouteSplash mark={{ src: "/icon-512.png", alt: "Foxhound" }} /> : <Outlet />}
        </div>
        <Footer variant="app" />
      </AdminShell>
    </div>
  );
}

// This does NOT catch appShellMiddleware's own throws (the demo read-only guard's 405): middleware runs before this layout's loader, so there is no rendered layout to attach to and root.tsx's ErrorBoundary (no header at all) catches it. It DOES catch an error thrown in a child route's loader or action after the middleware succeeded, which root.tsx's bare boundary would render for, discarding the account name, nav and context this layout resolved. Renders a minimal, self-contained header with no loaderData dependency, since the layout's own loader may or may not have succeeded. Same message selection as root.tsx, so a thrown data(message, {status}) still reads as its own message.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const rootTheme = useRouteLoaderData<typeof rootLoader>("root")?.theme ?? null;

  // Capsomer's error page (its failed Empty), as the root boundary draws it (app/root.tsx), under the shell's header.
  return (
    <div className="fh-cap fh-error-page" data-cap-site="foxhound" data-family="amber">
      <ErrorPage
        error={error}
        home="/console"
        homeLabel="Back to Foxhound"
        text={errorDetails(error, import.meta.env.DEV)}
        siteHeader={
          <div className="fh-site-header">
            <SiteHeader
              logo={headerLogo()}
              themePrefKey={THEME_PREF_KEY}
              {...themeMemory("account", rootTheme)}
              sheetTitle="Foxhound Menu"
              renderLink={renderHeaderLink}
            />
          </div>
        }
        dev={import.meta.env.DEV}
      />
    </div>
  );
}
