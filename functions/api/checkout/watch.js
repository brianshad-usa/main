/**
 * GET /api/checkout/watch  --  asked every 5 minutes by an outside timer (UptimeRobot)
 * -----------------------------------------------------------------------------
 * 200 { ok: true }   every paid order was taken in
 * 503 { ok: false }  an order is late, or the check itself can't run: the timer then warns Pro Link by itself, a second
 *                    way that needs neither GitHub nor our own email
 * The answer says nothing about orders or customers. However often the address is called: a Cloudflare location looks
 * at most once every 4 minutes, and the storage and Authorize.net are asked once an hour for the whole site.
 * Logic: functions/_lib/checkout/watch.js.
 */
import { json, log } from "../../_lib/checkout/core.js";
import { runWatch } from "../../_lib/checkout/watch.js";

const KEEP = 240;                                 // seconds

export async function onRequestGet({ request, env }) {
  const cache = globalThis.caches && globalThis.caches.default;
  const key = new Request(new URL("/api/checkout/watch/kept", request.url).toString());   // not a route
  const kept = cache && await cache.match(key).catch(() => null);
  let ok = kept ? kept.headers.get("X-Watch") === "ok" : null;
  if (ok === null) {
    try {
      ok = (await runWatch(env)).ok;
    } catch (e) {
      log({ outcome: "watch-error", part: "all", error: String(e && e.message || e).slice(0, 120) });
      ok = false;
    }
    if (cache) await cache.put(key, new Response("", { headers: { "Cache-Control": `max-age=${KEEP}`, "X-Watch": ok ? "ok" : "late" } })).catch(() => {});
  }
  return json(ok ? 200 : 503, { ok });
}

export async function onRequest(context) {
  const { method } = context.request;
  if (method !== "GET" && method !== "HEAD") return json(405, { ok: false });
  const r = await onRequestGet(context);
  return method === "HEAD" ? new Response(null, { status: r.status, headers: r.headers }) : r;
}
