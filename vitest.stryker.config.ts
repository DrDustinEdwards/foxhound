// For the StrykerJS baseline only, never `npm test` or CI. These tests assert on app source text, which Stryker rewrites, so they would fail on unmutated code; a mutant only they would kill counts as survived.
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";

import base from "./vitest.config";

const SOURCE_TEXT_TEST_FILES = [
  "test/ai-gateway-client.test.ts",
  "test/d1-backup.test.ts",
  "test/expiring-card-cron.test.ts",
  "test/live-send-flag.test.ts",
  "test/merchant-recovery-notification.test.ts",
  "test/multi-account.test.ts",
  "test/sequence-complete-notification.test.ts",
  "test/settings-email.test.ts",
  "test/settings-stripe.test.ts",
  "test/winback-creation.test.ts",
];

export default mergeConfig(
  base,
  defineConfig({
    test: { exclude: [...configDefaults.exclude, ...SOURCE_TEXT_TEST_FILES] },
  }),
);
