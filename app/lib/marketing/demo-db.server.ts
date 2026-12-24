import { getDb } from "~/db";
import { ensureDemoSeeded } from "~/lib/demo/seed";

/** The database with the demo account in it: what a product page's previews read. */
export async function demoDb(env: Env) {
  await ensureDemoSeeded(env);
  return getDb(env);
}
