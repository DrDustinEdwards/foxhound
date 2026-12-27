import { WorkerEntrypoint } from "cloudflare:workers";

// The admin API as a named entrypoint, reachable only through a service binding that names it: app.ts never routes /api/admin/v1, so a leaked admin key cannot call it over the internet. An admin-scope key AND an acting admin on ADMIN_EMAIL are still checked on every call.
export class AdminApi extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const { handleAdminApiRequest } = await import("~/lib/admin-api/handler.server");
    return (
      (await handleAdminApiRequest(request, this.env)) ??
      Response.json(
        { ok: false, error: "Not found." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      )
    );
  }
}
