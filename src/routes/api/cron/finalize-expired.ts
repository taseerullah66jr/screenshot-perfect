import { createFileRoute } from "@tanstack/react-router";
import { createHash, timingSafeEqual } from "node:crypto";

export const Route = createFileRoute("/api/cron/finalize-expired")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const cronSecret = process.env["CRON_SECRET"];
        const supabaseUrl = process.env["SUPABASE_URL"];
        const publishableKey = process.env["SUPABASE_PUBLISHABLE_KEY"];
        if (!cronSecret || !supabaseUrl || !publishableKey) {
          return Response.json(
            { error: "Cron or Cloud database configuration is missing." },
            { status: 500 },
          );
        }

        const match = /^Bearer ([^\s,]+)$/.exec(request.headers.get("authorization") ?? "");
        const supplied = match?.[1];
        if (!supplied) return new Response("Unauthorized", { status: 401 });
        const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
        if (!timingSafeEqual(digest(supplied), digest(cronSecret))) {
          return new Response("Unauthorized", { status: 401 });
        }

        const response = await fetch(
          `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/rpc/finalize_expired_attempts`,
          {
            method: "POST",
            headers: {
              apikey: publishableKey,
              "content-type": "application/json",
            },
            body: JSON.stringify({ p_cron_secret: cronSecret }),
          },
        );
        if (!response.ok) {
          console.error(`[PDC cron] Cloud finalization failed with status ${response.status}.`);
          return Response.json({ error: "Cloud deadline finalization failed." }, { status: 502 });
        }

        return Response.json({ finalized: await response.json() });
      },
    },
  },
});
