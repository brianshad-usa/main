/**
 * App #2: Google Workspace Security Assessment ($2,500, one-time, read-only). Not a route.
 *
 * Same business rules, checkout and hand-off as the Microsoft 365 assessment (./assessment-base.js);
 * spec: brianshad-usa/m365-security-agent, docs/website-integration.md, section "Google Workspace
 * Security Assessment".
 *
 * Google Workspace specifics: product id "gws-security-assessment" (the pages live at
 * /google-workspace-security-assessment), order ids GWS-YYMMDD-XXXX, access by domain-wide delegation
 * (access_method "google_dwd": the client's super admin authorizes Pro Link's read-only service
 * account in admin.google.com; the client ID and the read-only scopes arrive in the agent's email,
 * never on the website), and a REQUIRED google_admin_email: that super admin. No access-granted page
 * (Google has no redirect for this step).
 */
import { normEmail } from "../core.js";
import { AMOUNT, SCHEMA, AGENT_HANDOFF, fail, makeBuildOrder, makeIntake } from "./assessment-base.js";

const ADMIN_EMAIL_RE = new RegExp(SCHEMA.properties.google_admin_email.pattern);
const ADMIN_EMAIL_MAX = SCHEMA.properties.google_admin_email.maxLength;

const buildOrder = makeBuildOrder({
  id: "gws-security-assessment",
  accessMethod: "google_dwd",
  extras: ["google_admin_email"],
});

function appFields(input) {
  const adminEmail = normEmail(input.google_admin_email);
  if (!adminEmail) return fail("google_admin_email", "Please enter your Google Workspace super admin's email address.");
  if (adminEmail.length > ADMIN_EMAIL_MAX || !ADMIN_EMAIL_RE.test(adminEmail)) {
    return fail("google_admin_email", "Please enter a valid email address for your Google Workspace super admin.");
  }
  return { ok: true, fields: { google_admin_email: adminEmail } };
}

export default {
  id: "gws-security-assessment",
  name: "Google Workspace Security Assessment",
  amount: AMOUNT,
  orderPrefix: "GWS",
  pages: {
    product: "/google-workspace-security-assessment",
    order: "/google-workspace-security-assessment/order",
    thankYou: "/google-workspace-security-assessment/thank-you",
  },
  intake: makeIntake({ buildOrder, appFields }),
  buildOrder,
  schema: SCHEMA,
  handoff: AGENT_HANDOFF,
};
