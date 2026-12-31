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
 * One thing it does itself: a captured payment whose notification never came, or whose hand-off failed, goes through
 * the webhook's own code again, hourly. That asks Authorize.net, checks order and amount, takes the lock and looks for
 * an existing issue, so an order can't be handed off twice. It never charges or refunds, starts an intake or writes to
 * a customer. Nothing here depends on GitHub Actions.
 *
 * Anyone may call the address, from anywhere. So whatever costs something (listing the storage, asking Authorize.net,
 * trying a hand-off) happens once an hour for the whole site, not once per call; a call in between reads a few keys.
 */
import { anetConfig, anetRequest, getOrder, kvReady, log, merchantAuth, nowIso, sendAlert, KV_TTL_PAID } from "./core.js";
import { productByOrderId } from "./products.js";
import { issueState } from "./github.js";
import { processPayment } from "../../api/checkout/anet-webhook.js";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
export const LATE_AFTER = 15 * MIN;
const HOURLY = HOUR - 5 * MIN;                  // whatever the timer's rhythm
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

/** Run a job once an hour for the whole site, after a failure again in 10 minutes; in between, its last result. */
async function hourly(env, key, now, job) {
  const last = await recall(env, key);
  if (now - Date.parse(last.at) < HOURLY) return last;
  if (now - Date.parse(last.failed) < 10 * MIN) throw new Error("failed a moment ago");
  try {
    const result = { at: nowIso(new Date(now)), ...await job() };
    await remember(env, key, result);
    return result;
  } catch (e) {
    await remember(env, key, { ...last, failed: nowIso(new Date(now)) }).catch(() => {});
    throw e;
  }
}

/** Hand the order of a captured payment off, if that hasn't happened. True = it is handed off now. */
async function handOff(env, transId) {
  try {
    const r = await processPayment(env, String(transId), { eventType: "order-watch" });
    const a = await r.json();
    return a.ok === true && !a.ignored;
  } catch (e) {
    log({ outcome: "watch-error", part: "hand-off", trans: String(transId), error: String(e && e.message || e).slice(0, 120) });
    return false;
  }
}

/** One warning per step. The step counts as done only when the email really left. */
async function warn(env, key, seen, age, subject, lines) {
  const due = warningsDue(age);
  if (due <= (seen.warned || 0)) return;
  if (await sendAlert(env, `waiting-${key}-${due}`, subject, lines, { once: false })) await remember(env, key, { ...seen, warned: due });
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
  if (!issue && !(now - Date.parse(seen.tried) < HOURLY)) {         // Authorize.net's own next attempt can be two days away
    seen.tried = nowIso(new Date(now));
    await remember(env, id, seen);
    if (await handOff(env, rec.transaction_id)) return "ok";       // from now on its issue is watched
  }

  const why = {
    waiting: "The payment is confirmed and the order is stored, but the assessment system hasn't started on it. The usual cause: GitHub isn't running jobs (its monthly allowance is used up, or an outage).",
    unknown: `The payment is confirmed, but GitHub can't be asked whether the order was taken in (${state.reason}).`,
    "not handed off": "The payment is confirmed, but the order couldn't be handed to the assessment system. The earlier email says why. The website tries again every hour.",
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

const verified = (rec) => !!rec && (rec.status === "paid" || !!rec.verified_at);

/** Every verified order the intake hasn't been seen to touch. */
async function listOrders(env) {
  const ids = [];
  let cursor;
  do {
    const page = await env.ORDERS.list({ prefix: "order:", cursor });
    for (const k of page.keys) {
      const id = k.name.slice("order:".length);
      if (productByOrderId(id) && verified(await getOrder(env, id)) && !(await recall(env, id)).done) ids.push(id);
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return { ids };
}

/** Captured payments for our orders that the website never recorded (the notification didn't arrive). */
async function checkPayments(env, now) {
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
    if (verified(rec)) continue;                                                                   // checkOrder has it
    const age = now - Date.parse(t.submitTimeUTC);
    if (!(age >= LATE_AFTER)) continue;
    if (rec && await handOff(env, t.transId)) {
      await sendAlert(env, `no-notification-${id}`, `Order ${id} started late: Authorize.net's message didn't arrive${rec.mode === "sandbox" ? " (test)" : ""}`, [
        `The website found the payment (transaction ${t.transId}) by itself and started the order ${waited(age)} after it was paid. Nothing is lost, and the customer needs nothing from you.`,
        "Please check in Authorize.net, under Account > Account and API Settings > Webhooks Notifications, that the webhook for prolinksystems.com is Active. Until it is, every order starts up to an hour late.",
      ]);
      continue;
    }
    late = true;
    const key = `payment-${t.transId}`;
    await warn(env, key, await recall(env, key), age, `Payment for order ${id} arrived, but the order didn't start`, [
      `Authorize.net captured transaction ${t.transId} (${t.settleAmount}) ${waited(age)} ago. Its message to the website never arrived, and the website couldn't start the order by itself.`,
      rec ? "It tries again every hour. If there is another email about this order, that one names the reason."
        : "The website has no order with that number any more (unpaid orders are kept for 7 days). Look the customer up in the transaction and call them.",
      "Don't charge the customer again.", ...who(rec),
    ]);
  }
  return { late };
}

/** { ok, late, blind }: late = something waits and Pro Link was warned; blind = a check couldn't run for over an hour. */
export async function runWatch(env, now = Date.now()) {
  if (!kvReady(env) || typeof env.ORDERS.list !== "function" || !anetConfig(env)) return { ok: false, late: 0, blind: "settings" };
  let late = 0;
  const failed = [];
  const part = async (name, run) => {
    try {
      await run();
    } catch (e) {
      if (!failed.includes(name)) failed.push(name);
      log({ outcome: "watch-error", part: name, error: String(e && e.message || e).slice(0, 120) });
    }
  };
  await part("orders", () => hourly(env, "open", now, () => listOrders(env)));
  await part("orders", async () => {                              // the last list, and what was verified since
    const ids = new Set([...(await recall(env, "open")).ids || [], ...(await recall(env, "new")).ids || []]);
    for (const id of ids) {
      const rec = await getOrder(env, id);
      if (verified(rec) && await checkOrder(env, id, rec, now) === "late") late++;
    }
  });
  await part("payments", async () => {
    if ((await hourly(env, "payments", now, () => checkPayments(env, now))).late) late++;
  });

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
