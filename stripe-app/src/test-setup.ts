// Every backend call asks Stripe to sign it.
vi.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: vi.fn(async () => "t=1,v1=sig"),
}));

// Fixed so the approve link is known.
vi.mock("@stripe/ui-extension-sdk/oauth", () => ({
  __esModule: true,
  createOAuthState: vi.fn(async () => ({ state: "st_1", challenge: "ch_1" })),
}));

// setInterval is fake so a waiting panel never outlives its test; setTimeout stays real.
beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));
afterEach(() => vi.clearAllTimers());
