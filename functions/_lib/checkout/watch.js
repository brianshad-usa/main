/**
 * Order watch: no paid order may wait unnoticed. Not a route (functions/api/checkout/watch.js is).
 *
 * The assessment repository's intake labels the issue of every order it takes in, within half a minute of the
 * payment. This check compares three records from outside that repository:
 *   Authorize.net   which payments for our orders were captured (hourly)
 *   Workers KV      which orders the webhook verified and handed off
 *   GitHub issue    whether the intake has touched the order
 * and emails Pro Link when an order is late: after 15 minutes, 4 hours, 24 hours, then once a day.
 *
 * It only reads and emails Pro Link. It never charges or refunds, opens an issue, starts an intake or writes to a
 * customer, so it can't duplicate any of those. Nothing here depends on GitHub Actions.
 */
import { anetConfig, anetRequest, getOrder, kvReady, log, merchantAuth, nowIso, sendAlert, KV_TTL_PAID } from "./core.js";
import { productByOrderId } from "./products.js";
import { issueState } from "./github.js";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
export const LATE_AFTER = 15 * MIN;
const PAYMENTS_EVERY = HOUR - 5 * MIN;          // hourly, whatever the timer's rhythm
const CAPTURED = new Set(["capturedPendingSettlement", "settledSuccessfully"]);

/** How many warnings an order of this age should have had: 15 minutes, 4 hours, 24 hours, then one a day. */
export function warningsDue(age) {
  if (age < LATE_AFTER) return 0;
  if (age < 4 * HOUR) return 1;
  if (age < 24 * HOUR) return 2;
  return 2 + Math.floor(age / (24 * HOUR));
}

function waited(age) {
  const m = Math.round(age / MIN);
  if (m < 120) return `${m} minutes`;
  return m < 48 * 60 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`;
}

function who(rec) {
  const r = (rec && rec.record) || {};
  const c = r.company || {};
  const p = r.contact || {};
  return [
    c.name || c.domain ? `Company: ${[c.name, c.domain].filter(Boolean).join(", ")}` : "",
    p.name || p.email || p.phone ? `Contact: ${[p.name, p.email, p.phone].filter(Boolean).join(", ")}` : "",
  ].filter(Boolean);
}

const remember = (env, key, value) => env.ORDERS.put(`watch:${key}`, JSON.stringify(value), { expirationTtl: KV_TTL_PAID });
const recall = async (env, key) => (await env.ORDERS.get(`watch:${key}`, "json")) || {};

/** One warning per step. The step counts as done only when the email really left. */
async function warn(env, key, seen, age, subject, lines) {
  const due = warningsDue(age);
  if (due <= (seen.warned || 0)) return;
  if (await sendAlert(env, `waiting-${key}-${due}`, subject, lines, { once: false })) await remember(env, key, { warned: due });
}

/** A verified order: has the intake touched its issue? */
async function checkOrder(env, id, rec, now) {
  const seen = await recall(env, id);
  if (seen.done) return "ok";
  const product = productByOrderId(id);
  const age = now - Date.parse(rec.paid_at || rec.verified_at);
  const test = rec.mode === "sandbox" ? " (test)" : "";
  const issue = Number((/#(\d+)$/.exec(String(rec.handoff || "")) || [])[1]);
  const state = issue ? await issueState(env, product.handoff, issue) : { state: "not handed off" };

  if (state.state === "handled") {
    if (state.attention) {
      const sent = await sendAlert(env, `attention-${id}`, `Paid order ${id} needs a decision${test}`,
        ["The assessment system took the order in, but can't continue without you. Its reason is in the order's GitHub issue:", rec.handoff, ...who(rec)], { once: false });
      if (!sent) return "late";
    }
    await remember(env, id, { done: nowIso(new Date(now)) });
    return "ok";
  }
  if (age < LATE_AFTER) return "ok";

  const why = {
    waiting: "The payment is confirmed and the order is stored, but the assessment system hasn't started on it. The usual cause: GitHub isn't running jobs (its monthly allowance is used up, or an outage).",
    unknown: `The payment is confirmed, but GitHub can't be asked whether the order was taken in (${state.reason}).`,
    "not handed off": "The payment is confirmed, but the order couldn't be handed to the assessment system. The earlier email says why.",
  }[state.state];
  await warn(env, id, seen, age, `Paid order ${id} has been waiting for ${waited(age)}${test}`, [
    why,
    "The customer has NOT received the email with the access steps yet, although the confirmation page says so. Please call or write to them.",
    ...who(rec),
    rec.handoff ? `Order: ${rec.handoff}` : "Order details: Cloudflare, KV namespace of the checkout.",
    "Once GitHub runs jobs again: Actions > Order intake > Run workflow, with the number of that issue. Don't place or charge the order again.",
  ]);
  return "late";
}

/** Captured payments for our orders that the website never recorded (the notification didn't arrive). */
async function checkPayments(env, now) {
  const last = await recall(env, "payments");
  if (last.at && now - Date.parse(last.at) < PAYMENTS_EVERY) return last.late ? "late" : "ok";
  const anet = anetConfig(env);
  const ask = async (name, body) => {
    const r = await anetRequest(anet, { [name]: { merchantAuthentication: merchantAuth(env), ...body } });
    if (!r.ok) throw new Error(`${name} ${r.codes.join(",") || "failed"}`);
    return r.data;
  };
  const newest = { sorting: { orderBy: "submitTimeUTC", orderDescending: true }, paging: { limit: 1000, offset: 1 } };
  const list = [].concat((await ask("getUnsettledTransactionListRequest", newest)).transactions || []);
  for (const b of [].concat((await ask("getSettledBatchListRequest", {})).batchList || [])) {      // the last 24 hours
    list.push(...[].concat((await ask("getTransactionListRequest", { batchId: b.batchId, ...newest })).transactions || []));
  }
  let late = false;
  for (const t of list) {
    const id = String(t.invoiceNumber || "");
    if (!productByOrderId(id) || !CAPTURED.has(t.transactionStatus)) continue;
    const rec = await getOrder(env, id);
    if (rec && (rec.status === "paid" || rec.verified_at)) continue;                               // checkOrder has it
    const age = now - Date.parse(t.submitTimeUTC);
    if (!(age >= LATE_AFTER)) continue;
    late = true;
    const key = `payment-${t.transId}`;
    await warn(env, key, await recall(env, key), age, `Payment for order ${id} arrived, but the order didn't start`, [
      `Authorize.net captured transaction ${t.transId} (${t.settleAmount}) ${waited(age)} ago. The website never received the payment notification, so nothing has started.`,
      rec ? "The order itself is stored. Authorize.net repeats its message for about 9 days, but only while its webhook is Active: please check that now (Account > Account and API Settings > Webhooks Notifications). If the order hasn't started by tomorrow, it has to be handed over by hand."
        : "The website has no order with that number any more (unpaid orders are kept for 7 days). Look the customer up in the transaction and call them.",
      "Don't charge the customer again.", ...who(rec),
    ]);
  }
  await remember(env, "payments", { at: nowIso(new Date(now)), late });
  return late ? "late" : "ok";
}

/** { ok, late, blind }: late = something waits and Pro Link was warned; blind = a check couldn't run for over an hour. */
export async function runWatch(env, now = Date.now()) {
  if (!kvReady(env) || typeof env.ORDERS.list !== "function" || !anetConfig(env)) return { ok: false, late: 0, blind: "settings" };
  let late = 0;
  const failed = [];
  try {
    let cursor;
    do {
      const page = await env.ORDERS.list({ prefix: "order:", cursor });
      for (const k of page.keys) {
        const id = k.name.slice("order:".length);
        const rec = productByOrderId(id) && await getOrder(env, id);
        if (rec && (rec.status === "paid" || rec.verified_at) && await checkOrder(env, id, rec, now) === "late") late++;
      }
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
  } catch (e) {
    failed.push("orders");
    log({ outcome: "watch-error", part: "orders", error: String(e && e.message || e).slice(0, 120) });
  }
  try {
    if (await checkPayments(env, now) === "late") late++;
  } catch (e) {
    failed.push("payments");
    log({ outcome: "watch-error", part: "payments", error: String(e && e.message || e).slice(0, 120) });
  }

  // A short hiccup is no alarm; a check that can't run for an hour is.
  let blind = "";
  try {
    const was = await recall(env, "blind");
    if (failed.length) {
      if (!was.since) await remember(env, "blind", { since: nowIso(new Date(now)) });
      else if (now - Date.parse(was.since) >= HOUR) {
        blind = failed.join(" and ");
        await sendAlert(env, "watch-blind", "The order watch can't do its checks",
          [`For over an hour it couldn't read: ${blind}. Paid orders still reach you by email, but a late one wouldn't be noticed.`]);
      }
    } else if (was.since) await remember(env, "blind", {});
  } catch (e) {
    blind = "storage";
  }
  if (late || blind) log({ outcome: "watch", late, blind });
  return { ok: !late && !blind, late, blind };
}
