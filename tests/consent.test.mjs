// Node tests for /assets/js/consent.js (consent defaults + the SiteFootprint loader, 2026-12-17), run in a vm sandbox
// with a small fake window and document. Run from the repo root:
//   node --test tests/consent.test.mjs
// Proves:
//   - the Google Consent Mode / Microsoft UET defaults and updates are exactly what they were before the loader was
//     added (US, EEA, Global Privacy Control, saved choices, changing a choice);
//   - SiteFootprint (Brian's own session replay) loads only with analytics allowed, never with Global Privacy Control,
//     never on a page with <meta name="pls-recording" content="off">, and only after the first scroll / tap / key press
//     or 6 s after load; it is told to start only after a fresh consent check; the thank-you panels are masked first;
//   - an ad click id in the address or referrer does not matter, and neither does the advertising choice (Brian,
//     2026-12-17): SiteFootprint's own script strips click ids in the browser;
//   - a choice that no longer allows it stops it at once and leaves no SiteFootprint opt-out flag behind; allowing
//     it again restarts it; a withdrawal while the script is still downloading means it never starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SCRIPT = readFileSync(new URL("../assets/js/consent.js", import.meta.url), "utf8");
const SF_SRC = "https://sitefootprint.brian-shad.workers.dev/t.js";
const SF_SITE = "bbc7d26683b74373e4a89882";
const OPT_OUT_META = 'meta[name="pls-recording"][content="off"]';

function makeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    has: (k) => m.has(k),
  };
}

// opts: tz, gpc, saved ({analytics, ads}), host, readyState, optOutMeta, panels (number of thank-you panels),
//       search (the address's query string), referrer
function load(opts = {}) {
  const {
    tz = "America/Los_Angeles", gpc = false, saved = null, host = "prolinksystems.com",
    readyState = "complete", optOutMeta = false, panels = 2, search = "", referrer = "",
  } = opts;
  const listeners = { win: [], doc: [] };
  const timers = [];
  const appended = [];
  const ls = makeStorage(saved ? { pls_consent_v1: JSON.stringify({ v: 1, analytics: saved.analytics, ads: saved.ads }) } : {});
  const shown = Array.from({ length: panels }, () => {
    const cls = new Set();
    return { cls, classList: { add: (c) => cls.add(c) } };
  });
  const add = (list) => (type, fn, o) => {
    const capture = typeof o === "boolean" ? o : !!(o && o.capture);
    if (!list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) list.push({ type, fn, capture });
  };
  const remove = (list) => (type, fn, o) => {
    const capture = typeof o === "boolean" ? o : !!(o && o.capture);
    const i = list.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
    if (i >= 0) list.splice(i, 1);
  };
  const document = {
    readyState,
    referrer,
    addEventListener: add(listeners.doc),
    removeEventListener: remove(listeners.doc),
    querySelector: (sel) => (sel === OPT_OUT_META && optOutMeta ? { tagName: "META" } : null),
    querySelectorAll: (sel) => (sel.includes(".form-success") ? shown : []),
    createElement: (tag) => {
      const attrs = {};
      return { tagName: tag.toUpperCase(), attrs, setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] };
    },
    head: { appendChild: (el) => { appended.push(el); return el; } },
    documentElement: { appendChild: (el) => { appended.push(el); return el; } },
  };
  const window = {
    location: { hostname: host, search, href: "https://" + host + "/" + search, reloads: 0, reload() { this.reloads++; } },
    localStorage: ls,
    sessionStorage: makeStorage(),
    addEventListener: add(listeners.win),
    removeEventListener: remove(listeners.win),
    dispatchEvent: () => true,
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }
  const ctx = {
    window, document, CustomEvent, URLSearchParams, JSON, Date,
    navigator: { globalPrivacyControl: gpc },
    Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: tz }) }) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  };
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx, { filename: "consent.js" });
  const fire = (who, type) => {
    for (const l of [...listeners[who]].filter((x) => x.type === type)) l.fn({ type, target: null });
  };
  return {
    window, document, listeners, timers, appended, shown, ls,
    scroll: () => fire("win", "scroll"),
    tap: () => fire("win", "pointerdown"),
    pageLoaded: () => fire("win", "load"),
    domReady: () => { document.readyState = "interactive"; fire("doc", "DOMContentLoaded"); },
    runTimers: () => { const due = timers.splice(0); due.forEach((t) => t.fn()); return due.map((t) => t.ms); },
    sfScripts: () => appended.filter((el) => el.tagName === "SCRIPT" && el.src === SF_SRC),
    // what t.js exposes once it has run (data-require-consent: it waits for consent())
    fakeTracker: () => {
      const calls = [];
      window.siteFootprint = {
        __loaded: true,
        consent: () => calls.push("consent"),
        optOut: () => { ls.setItem("sf_optout", "1"); calls.push("optOut"); },
        optIn: () => { ls.removeItem("sf_optout"); calls.push("optIn"); },
      };
      return calls;
    },
    // copied out of the sandbox's realm (JSON round trip), so deepEqual compares values, not prototypes
    dataLayer: () => JSON.parse(JSON.stringify(Array.from(window.dataLayer, (a) => Array.from(a)))),
    uetq: () => JSON.parse(JSON.stringify(window.uetq)),
    state: () => JSON.parse(JSON.stringify(window.plsConsent.state())),
  };
}

// ------------------------------------------------------------------ consent defaults are unchanged
// Golden values recorded from consent.js?v=20261125 (production before the SiteFootprint loader), 2026-12-17.
const DENY_EEA = ["consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied",
  analytics_storage: "denied", region: ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IS",
    "IE", "IT", "LV", "LI", "LT", "LU", "MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "CH"], wait_for_update: 500 }];
const sig = (a, ads) => ({ ad_storage: ads ? "granted" : "denied", ad_user_data: ads ? "granted" : "denied",
  ad_personalization: "denied", analytics_storage: a ? "granted" : "denied" });

test("US visitor: consent defaults unchanged (analytics + ads on, ad personalization off)", () => {
  const p = load();
  assert.deepEqual(p.dataLayer(), [DENY_EEA, ["consent", "default", sig(true, true)],
    ["set", "ads_data_redaction", false], ["set", "restricted_data_processing", false]]);
  assert.deepEqual(p.uetq(), ["consent", "default", { ad_storage: "granted" }]);
});

test("EEA visitor: consent defaults unchanged (everything denied until a choice)", () => {
  const p = load({ tz: "Europe/Berlin" });
  assert.deepEqual(p.dataLayer(), [DENY_EEA, ["consent", "default", sig(false, false)],
    ["set", "ads_data_redaction", true], ["set", "restricted_data_processing", true]]);
  assert.deepEqual(p.uetq(), ["consent", "default", { ad_storage: "denied" }]);
});

test("Global Privacy Control: advertising off, analytics on, as before", () => {
  const p = load({ gpc: true });
  assert.deepEqual(p.dataLayer()[1], ["consent", "default", sig(true, false)]);
  assert.deepEqual(p.state(), { analytics: true, ads: false, gpc: true, region: "other", saved: false });
});

test("a saved choice applies inside the EEA default too, as before", () => {
  const p = load({ tz: "Europe/Paris", saved: { analytics: true, ads: false } });
  assert.deepEqual(p.dataLayer(), [DENY_EEA, ["consent", "default", sig(true, false)], ["consent", "update", sig(true, false)],
    ["set", "ads_data_redaction", true], ["set", "restricted_data_processing", true]]);
});

test("changing a choice sends the same updates as before and saves it", () => {
  const p = load();
  p.window.plsConsent.set({ analytics: false, ads: false }, "test");
  assert.deepEqual(p.dataLayer().slice(4), [["consent", "update", sig(false, false)],
    ["set", "ads_data_redaction", true], ["set", "restricted_data_processing", true]]);
  assert.deepEqual(p.uetq().slice(3), ["consent", "update", { ad_storage: "denied" }]);
  const savedChoice = JSON.parse(p.ls.getItem("pls_consent_v1"));
  assert.equal(savedChoice.analytics, false);
  assert.equal(savedChoice.src, "test");
});

// ------------------------------------------------------------------ SiteFootprint loader
test("SiteFootprint: nothing loads with the page; the first scroll loads it once, masked panels first", () => {
  const p = load();
  p.pageLoaded();
  assert.equal(p.sfScripts().length, 0, "not during page load");
  p.scroll();
  const s = p.sfScripts();
  assert.equal(s.length, 1);
  assert.equal(s[0].async, true);
  assert.equal(s[0].attrs["data-site"], SF_SITE);
  assert.equal(s[0].attrs["data-require-consent"], "true", "it waits to be told to start");
  for (const el of p.shown) assert.ok(el.cls.has("sf-mask"), "thank-you panels masked before it loads");
  p.tap(); p.scroll(); p.runTimers();
  assert.equal(p.sfScripts().length, 1, "never twice");
  const calls = p.fakeTracker();
  s[0].onload();
  assert.deepEqual(calls, ["consent"]);
});

test("SiteFootprint: without any interaction it loads 6 s after the page has loaded", () => {
  const p = load();
  p.pageLoaded();
  assert.deepEqual(p.runTimers(), [6000]);
  assert.equal(p.sfScripts().length, 1);
});

test("SiteFootprint: an EEA visitor gets nothing until they allow analytics, then it loads at once", () => {
  const p = load({ tz: "Europe/Berlin" });
  p.pageLoaded(); p.scroll(); p.tap(); p.runTimers();
  assert.equal(p.sfScripts().length, 0);
  p.window.plsConsent.set({ analytics: true, ads: false }, "banner");
  assert.equal(p.sfScripts().length, 1);
  const calls = p.fakeTracker();
  p.sfScripts()[0].onload();
  assert.deepEqual(calls, ["consent"]);
});

test("SiteFootprint: never with Global Privacy Control", () => {
  const p = load({ gpc: true });
  p.pageLoaded(); p.scroll(); p.runTimers();
  assert.equal(p.sfScripts().length, 0);
});

test("SiteFootprint: never after the visitor turned analytics off earlier", () => {
  const p = load({ saved: { analytics: false, ads: true } });
  p.pageLoaded(); p.scroll(); p.runTimers();
  assert.equal(p.sfScripts().length, 0);
});

test('SiteFootprint: never on a page with <meta name="pls-recording" content="off"> (checkout)', () => {
  const p = load({ optOutMeta: true });
  p.pageLoaded(); p.scroll(); p.tap(); p.runTimers();
  assert.equal(p.sfScripts().length, 0);
  p.window.plsConsent.set({ analytics: true, ads: true });
  assert.equal(p.sfScripts().length, 0);
});

test("SiteFootprint: turning analytics off stops it at once, with no flag left behind; on again restarts it", () => {
  const p = load();
  p.scroll();
  const calls = p.fakeTracker();
  p.sfScripts()[0].onload();
  p.window.plsConsent.set({ analytics: false, ads: true }, "settings");
  assert.deepEqual(calls, ["consent", "optOut"]);
  assert.equal(p.ls.has("sf_optout"), false, "the saved site choice decides, not a SiteFootprint flag");
  p.window.plsConsent.set({ analytics: true, ads: true }, "settings");
  assert.deepEqual(calls, ["consent", "optOut", "consent"]);
  assert.equal(p.sfScripts().length, 1, "restarted, not loaded again");
});

test("SiteFootprint: advertising off + an ad click id in the address or referrer: it still loads (rule lifted 2026-12-17)", () => {
  for (const o of [{ search: "?gclid=TEST123" }, { search: "?utm_source=x&msclkid=abc" }, { search: "?_gl=1*abc" },
    { referrer: "https://prolinksystems.com/managed-it-services?gbraid=0AAA" }]) {
    const p = load({ saved: { analytics: true, ads: false }, ...o });
    p.scroll();
    assert.equal(p.sfScripts().length, 1, JSON.stringify(o));
  }
  const clean = load({ saved: { analytics: true, ads: false }, search: "?utm_source=google&utm_medium=cpc" });
  clean.scroll();
  assert.equal(clean.sfScripts().length, 1, "campaign tags alone are fine");
  const adsOn = load({ search: "?gclid=TEST123" });
  adsOn.scroll();
  assert.equal(adsOn.sfScripts().length, 1, "advertising allowed");
  const gpcClick = load({ gpc: true, search: "?gclid=TEST123" });
  gpcClick.pageLoaded(); gpcClick.scroll(); gpcClick.runTimers();
  assert.equal(gpcClick.sfScripts().length, 0, "Global Privacy Control still keeps it off");
  const noAnalytics = load({ saved: { analytics: false, ads: true }, search: "?gclid=TEST123" });
  noAnalytics.pageLoaded(); noAnalytics.scroll(); noAnalytics.runTimers();
  assert.equal(noAnalytics.sfScripts().length, 0, "analytics off still keeps it off");
});

test("SiteFootprint: advertising turned off mid-visit on a click-id page keeps recording (analytics still on)", () => {
  const p = load({ search: "?gclid=TEST123" });
  p.scroll();
  const calls = p.fakeTracker();
  p.sfScripts()[0].onload();
  p.window.plsConsent.set({ analytics: true, ads: false }, "settings");
  assert.equal(calls.includes("optOut"), false, JSON.stringify(calls));
  assert.equal(calls[0], "consent");
  assert.equal(p.ls.has("sf_optout"), false);
});

test("SiteFootprint: analytics turned off while the script is still downloading: it never starts", () => {
  const p = load();
  p.scroll();
  p.window.plsConsent.set({ analytics: false, ads: true });
  const calls = p.fakeTracker();
  p.sfScripts()[0].onload();
  assert.deepEqual(calls, []);
});

test("SiteFootprint: a scroll while the page is still arriving waits for the whole page", () => {
  const p = load({ readyState: "loading" });
  p.scroll(); p.scroll();
  assert.equal(p.sfScripts().length, 0);
  p.domReady();
  assert.equal(p.sfScripts().length, 1);
  for (const el of p.shown) assert.ok(el.cls.has("sf-mask"));
});

test("SiteFootprint: a broken page API never throws into the page", () => {
  const p = load();
  p.document.createElement = () => { throw new Error("boom"); };
  assert.doesNotThrow(() => p.scroll());
  assert.doesNotThrow(() => p.window.plsConsent.set({ analytics: false, ads: false }));
  p.window.siteFootprint = { optOut: () => { throw new Error("boom"); } };
  assert.doesNotThrow(() => p.window.plsConsent.set({ analytics: true, ads: true }));
  assert.doesNotThrow(() => p.window.plsConsent.set({ analytics: false, ads: true }));
});
