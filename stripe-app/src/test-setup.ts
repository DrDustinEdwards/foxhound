// Runs before every test file.

// Every backend call asks Stripe to sign it; the tests answer with a fixed signature.
vi.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: vi.fn(async () => "t=1,v1=sig"),
}));

// Stripe's PKCE pair for the approve link; fixed so the link is known.
vi.mock("@stripe/ui-extension-sdk/oauth", () => ({
  __esModule: true,
  createOAuthState: vi.fn(async () => ({ state: "st_1", challenge: "ch_1" })),
}));

// setInterval is fake, so a panel left waiting for a sign-in never outlives its test; the views' round trips
// use setTimeout and promises, which stay real.
beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
afterEach(() => vi.clearAllTimers());
