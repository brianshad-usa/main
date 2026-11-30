/**
 * App #1: Microsoft 365 Security Assessment ($2,500, one-time, read-only). Not a route.
 *
 * The website sells, takes payment and hands over ONE verified order; the assessment
 * agent (private repo brianshad-usa/m365-security-agent, spec docs/website-integration.md)
 * does everything after: Pro Link's approval, the read-only assessment, Pro Link's review
 * of the report, and the client emails. Shared rules, intake and hand-off: ./assessment-base.js.
 *
 * Microsoft 365 specifics: order ids M365-YYMMDD-XXXX, access by app consent + the view-only
 * Global Reader role (access_method "prolink_app"), and an OPTIONAL Global Administrator
 * (technical_contact: name + email, both or neither) who receives the setup email.
 */
import { cleanLine, normEmail } from "../core.js";
import { AMOUNT, SCHEMA, EMAIL_RE, AGENT_HANDOFF, fail, len, makeBuildOrder, makeIntake } from "./assessment-base.js";

const buildOrder = makeBuildOrder({
  id: "m365-security-assessment",
  accessMethod: "prolink_app",
  extras: ["technical_contact"],
});

function appFields(input) {
  const techName = cleanLine(input.tech_name, 120);
  const techEmail = normEmail(input.tech_email);
  if (!techName && !techEmail) return { ok: true, fields: {} };
  if (len(techName) < 2) return fail("tech_name", "Enter your Global Administrator's name and email address, or leave both blank.");
  if (techEmail.length > 254 || !EMAIL_RE.test(techEmail)) {
    return fail("tech_email", "Enter your Global Administrator's name and email address, or leave both blank.");
  }
  return { ok: true, fields: { technical_contact: { name: techName, email: techEmail } } };
}

export default {
  id: "m365-security-assessment",
  name: "Microsoft 365 Security Assessment",
  amount: AMOUNT,
  orderPrefix: "M365",
  pages: {
    product: "/m365-security-assessment",
    order: "/m365-security-assessment/order",
    thankYou: "/m365-security-assessment/thank-you",
  },
  intake: makeIntake({ buildOrder, appFields }),
  buildOrder,
  schema: SCHEMA,
  handoff: AGENT_HANDOFF,
};
