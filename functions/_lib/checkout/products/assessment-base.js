/**
 * Shared building blocks for the security-assessment apps (Microsoft 365, Google Workspace). Not a route.
 *
 * Every assessment app sells the same thing the same way: one-time, read-only, $2,500, Pro Link
 * Systems approves the engagement before it runs, findings by severity, the authorization wording
 * Brian approved (with the product's name in it) and ONE hand-off: a GitHub issue in the assessment
 * agent's private repo (spec: brianshad-usa/m365-security-agent, docs/website-integration.md). The
 * order JSON must satisfy the agent's schema (copied in ../schemas/m365-assessment-order-v1.js; one
 * contract for every app, its allOf/if/then rules pair each product with its order-id prefix and
 * access method): unknown fields make the agent reject the order.
 *
 * A product module adds only what differs: id, name, order-id prefix, pages, access method and its
 * own form fields (appFields).
 */
import { cleanLine, cleanText, normDomain, normEmail, validate } from "../core.js";
import SCHEMA from "../schemas/m365-assessment-order-v1.js";

export { SCHEMA };
export const AMOUNT = "2500.00";
export const TERMS_VERSION = "2026-11";   // the authorization wording on the order pages (approved 2026-11-19)
export const ORDER_SCHEMA_ID = "prolink.m365-assessment-order/v1";

// Field rules come straight from the schema so the forms can't drift from the contract.
const P = SCHEMA.properties;
export const DOMAIN_RE = new RegExp(P.company.properties.domain.pattern);
export const EMAIL_RE = new RegExp(P.contact.properties.email.pattern);
const EMPLOYEES = P.company.properties.employees.enum;

export const fail = (field, message) => ({ ok: false, field, message });
export const len = (s) => Array.from(s).length;

export function cleanSource(src) {
  if (!src || typeof src !== "object") return null;
  const out = {};
  const page = cleanLine(src.page, 400).split(/[?#]/)[0];
  if (page.startsWith("/")) out.page = page.slice(0, 200);
  for (const k of ["utm_source", "utm_medium", "utm_campaign"]) {
    const v = cleanLine(src[k], 100);
    if (v) out[k] = v;
  }
  // An ad click id is stored only while advertising measurement is allowed: checkout.js says "on", and start.js turns
  // it off for Global Privacy Control (privacy policy section 7; the rule of /contact-form.js and /api/contact).
  const gclid = src.ad_measurement === "on" ? cleanLine(src.gclid, 200) : "";
  if (gclid) out.gclid = gclid;
  return Object.keys(out).length ? out : null;
}

/**
 * The paid order in the agent's key order. `extras` names the app-specific record fields that sit
 * between contact and access_method (M365: technical_contact; Google Workspace: google_admin_email).
 */
export function makeBuildOrder({ id, accessMethod, extras }) {
  return function buildOrder(record, payment, ctx) {
    const order = {
      schema: ORDER_SCHEMA_ID,
      order_id: ctx.orderId,
      placed_at: ctx.placedAt,
      product: id,
      company: record.company,
      contact: record.contact,
    };
    for (const k of extras) {
      if (record[k] !== undefined && record[k] !== null) order[k] = record[k];
    }
    order.access_method = accessMethod;      // always access the client grants; never an account or a password
    order.payment = {
      processor: "authorize.net",
      transaction_id: String(payment.transactionId),
      amount: payment.amount,
      currency: "USD",
      status: "captured",
      verified_at: payment.verifiedAt,
    };
    if (payment.last4) order.payment.card_last4 = payment.last4;
    order.authorization = record.authorization;
    if (ctx.sandbox) order.test = true;       // sandbox orders: the agent validates, replies, does nothing else
    order.pre_call_requested = record.pre_call_requested === true;
    order.notes = record.notes || "";
    if (record.source) order.source = record.source;
    return order;
  };
}

/**
 * Order-form intake shared by every assessment app. appFields(input) validates the app's own fields
 * and returns { ok: true, fields } (merged into the record after contact) or fail(field, message).
 */
export function makeIntake({ buildOrder, appFields }) {
  return function intake(input, ctx) {
    const company = { name: cleanLine(input.company_name, 120), domain: normDomain(input.company_domain) };
    if (len(company.name) < 2) return fail("company_name", "Please enter your company name.");
    if (!DOMAIN_RE.test(company.domain)) {
      return fail("company_domain", "Please enter the domain your company email uses, like acme.com.");
    }
    const employees = cleanLine(input.employees, 20);
    if (employees) {
      if (!EMPLOYEES.includes(employees)) return fail("employees", "Please choose your number of employees.");
      company.employees = employees;
    }

    const contact = { name: cleanLine(input.contact_name, 120), email: normEmail(input.contact_email) };
    if (len(contact.name) < 2) return fail("contact_name", "Please enter your name.");
    if (contact.email.length > 254 || !EMAIL_RE.test(contact.email)) {
      return fail("contact_email", "Please enter a valid email address.");
    }
    const title = cleanLine(input.contact_title, 120);
    if (title) contact.title = title;
    const phone = cleanLine(input.contact_phone, 40);
    if (phone) contact.phone = phone;

    const app = appFields(input);
    if (!app.ok) return app;

    if (input.auth_accepted !== true) return fail("auth_accepted", "Please check the authorization box to continue.");
    const signer = cleanLine(input.auth_name, 120);
    if (len(signer) < 2) return fail("auth_name", "Please type your full name to sign the authorization.");
    const authorization = { accepted: true, terms_version: TERMS_VERSION, accepted_at: ctx.now, signer_name: signer };
    const signerTitle = cleanLine(input.auth_title, 120);
    if (signerTitle) authorization.signer_title = signerTitle;
    if (ctx.ip) authorization.ip = ctx.ip;

    const notes = cleanText(input.notes);
    if (len(notes) > 1000) return fail("notes", "Notes can be up to 1,000 characters.");

    const record = Object.assign({ company, contact }, app.fields);
    record.authorization = authorization;
    record.pre_call_requested = input.pre_call === true;
    record.notes = notes;
    const source = cleanSource(input.source);
    if (source) record.source = source;

    // Prove now that the paid order will satisfy the agent's schema, so a payment can never
    // end in an order the agent rejects.
    const probe = buildOrder(record,
      { transactionId: "1", amount: AMOUNT, verifiedAt: ctx.now, last4: "0000" },
      { orderId: ctx.orderId, placedAt: ctx.now, sandbox: ctx.sandbox });
    const errors = validate(SCHEMA, probe);
    if (errors.length) return { ok: false, field: null, message: "Please check the form and try again.", errors };

    return { ok: true, record, email: contact.email };
  };
}

/** One GitHub issue per paid order in the assessment agent's private repo (every assessment app). */
export const AGENT_HANDOFF = Object.freeze({
  type: "github-issue",
  repo: "brianshad-usa/m365-security-agent",
  tokenEnv: "GITHUB_ORDERS_TOKEN",
  titlePrefix: "[order]",
  title(order) {
    return `[order] ${order.order_id} ${cleanLine(order.company.name, 100)}`;
  },
  body(order) {
    // Backticks are escaped inside the JSON (` is the same character once parsed) so text a
    // customer typed can never close the ```json fence the agent reads.
    const payload = JSON.stringify(order, null, 2).replace(/`/g, "\\u0060");
    return "Paid order from prolinksystems.com\n\n<!-- prolink-order:v1 -->\n```json\n" + payload + "\n```\n";
  },
});
