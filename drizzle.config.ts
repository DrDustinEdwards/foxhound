import { defineConfig } from "drizzle-kit";

// Migration generation only; apply with `cf d1 migrations apply` (docs/schema/README.md), so no D1 credentials here.
export default defineConfig({
  dialect: "sqlite",
  // Business tables plus Better Auth's generated tables, in one migration stream.
  schema: ["./app/db/schema/*.ts", "./app/db/auth-schema.ts"],
  out: "./drizzle/migrations",
});
