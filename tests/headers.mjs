// Reads _headers the way Cloudflare Pages applies it, so the tests serve the site with the same headers
// and check-headers.mjs can compare a deployment against the file.
// https://developers.cloudflare.com/pages/configuration/headers/
// Rules apply in file order. A header set again is joined to the earlier value with ", ";
// "! Name" drops what earlier rules set. "*" matches anything, ":name" anything up to the next "/".
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const CSP = "content-security-policy";
export const CSP_REPORT_ONLY = "content-security-policy-report-only";

export function parseHeaders(text) {
    const rules = [];
    for (const line of text.split("\n")) {
        if (!line.trim() || line.trimStart().startsWith("#")) continue;
        if (!/^\s/.test(line)) {
            rules.push({ path: line.trim(), entries: [] });
            continue;
        }
        const rule = rules.at(-1);
        if (!rule) throw new Error(`_headers: "${line.trim()}" comes before any path`);
        const entry = line.trim();
        if (entry.startsWith("! ")) {
            rule.entries.push({ detach: entry.slice(2).trim().toLowerCase() });
        } else {
            const colon = entry.indexOf(":");
            if (colon < 1) throw new Error(`_headers: "${entry}" is not "Name: value"`);
            rule.entries.push({ name: entry.slice(0, colon).trim().toLowerCase(), value: entry.slice(colon + 1).trim() });
        }
    }
    return rules;
}

const escape = (text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
const matcher = (pattern) => new RegExp(`^${pattern.split(/(\*|:[A-Za-z]\w*)/)
    .map((part, i) => (i % 2 ? (part === "*" ? ".*" : "[^/]+") : escape(part))).join("")}$`);

// The headers Cloudflare sends for `path`, by lowercase name.
export function headersFor(path, rules = parseHeaders(readFileSync(new URL("../_headers", import.meta.url), "utf8"))) {
    const headers = {};
    for (const rule of rules.filter(({ path: pattern }) => matcher(pattern).test(path))) {
        for (const entry of rule.entries) {
            if (entry.detach) delete headers[entry.detach];
            else headers[entry.name] = headers[entry.name] ? `${headers[entry.name]}, ${entry.value}` : entry.value;
        }
    }
    return headers;
}

// A policy as a Map from directive to its list of sources.
export const parsePolicy = (policy) => new Map(policy.split(";").map((part) => part.trim()).filter(Boolean)
    .map((part) => {
        const [directive, ...sources] = part.split(/\s+/);
        return [directive, sources];
    }));

const comparable = (policy) => [...parsePolicy(policy)]
    .filter(([directive]) => directive !== "report-uri" && directive !== "report-to")
    .map(([directive, sources]) => [directive, ...sources].join(" ")).join("; ");

// What is wrong with the Content-Security-Policy a page at `url` arrived with, compared with _headers, or null.
// `received` holds the response headers by lowercase name. With `enforce`, a report-only policy is expected
// as an enforced one (CSP_MODE=enforce in the tests). Reporting addresses are left out of the comparison.
export function policyProblem(url, received, { enforce = false } = {}) {
    const path = new URL(url).pathname;
    const expected = headersFor(path);
    const name = expected[CSP] ? CSP : expected[CSP_REPORT_ONLY] ? CSP_REPORT_ONLY : null;
    if (!name) return null;
    const sent = enforce ? CSP : name;
    const other = sent === CSP ? CSP_REPORT_ONLY : CSP;
    if (received[other] && !expected[other]) return `${path}: unexpected ${other} header`;
    if (!received[sent]) return `${path}: no ${sent} header`;
    // A comma separates whole policies: two rules were joined instead of one replacing the other.
    const count = received[sent].split(",").length;
    if (count > 1) return `${path}: ${count} policies in ${sent}, joined with a comma`;
    const [got, want] = [comparable(received[sent]), comparable(expected[name])];
    return got === want ? null : `${path}: ${sent} differs from _headers\n  got:      ${got}\n  expected: ${want}`;
}
