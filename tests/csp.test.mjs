// The Content-Security-Policy in _headers: `npm run test:units` in this folder.
// Each page gets the strict policy plus only what it needs, and the hashes match the scripts they allow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CSP, CSP_REPORT_ONLY, headersFor, parseHeaders, parsePolicy, policyProblem, ROOT } from "./headers.mjs";
import { NAVIGATION } from "../js/studio-preview.js";

const sha256 = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const policyAt = (path) => {
    const headers = headersFor(path);
    assert.ok(!headers[CSP_REPORT_ONLY], `${path} has no report-only policy left over`);
    const policy = headers[CSP];
    assert.ok(policy, `${path} has an enforced Content-Security-Policy`);
    assert.ok(!/,\s*default-src/.test(policy), `${path} gets one policy, not two joined by a comma`);
    return parsePolicy(policy);
};

// Every page, at each address it is served from, and what it needs beyond the strict policy.
// "python": runs Skulpt. "preview": shows student HTML and CSS in srcdoc frames. "navigation": the Estúdio's preview script.
const PAGES = {
    "index.html": { paths: ["/", "/index.html"], needs: ["python"] },
    "dashboard.html": { paths: ["/dashboard", "/dashboard.html"], needs: ["python"] },
    "lesson.html": { paths: ["/lesson", "/lesson.html"], needs: ["python", "preview"] },
    "estudio.html": { paths: ["/estudio", "/estudio.html"], needs: ["python", "preview", "navigation"] },
    "lessons.html": { paths: ["/lessons", "/lessons.html"], needs: [] },
    "login.html": { paths: ["/login", "/login.html"], needs: [] },
    "signup.html": { paths: ["/signup", "/signup.html"], needs: [] },
    "estilo.html": { paths: ["/estilo", "/estilo.html"], needs: [] },
    "404.html": { paths: ["/404.html", "/no-such-page"], needs: [] }
};

// What each need adds to the policy, directive by directive.
const ADDS = {
    python: { "script-src": ["'unsafe-eval'"] },
    preview: {
        "style-src": ["'unsafe-inline'", "https:"],
        "img-src": ["https:"],
        "font-src": ["https:", "data:"]
    },
    navigation: { "script-src": [sha256(NAVIGATION)] }
};
// The strict policy's own hosts that a broader source (https:) makes unnecessary.
const COVERED_BY_HTTPS = ["https://fonts.googleapis.com", "https://fonts.gstatic.com"];

test("every page has an entry here, so a new page needs a decision about its policy", () => {
    const pages = readdirSync(ROOT).filter((name) => name.endsWith(".html")).sort();
    assert.deepEqual(pages, Object.keys(PAGES).sort());
});

test("the strict policy allows no eval, no inline code but the hashed theme script, and nothing from anywhere", () => {
    const strict = policyAt("/login");
    const all = [...strict.values()].flat();
    assert.ok(!all.includes("'unsafe-eval'") && !all.includes("'unsafe-inline'"));
    assert.ok(!all.includes("*") && !all.includes("https:"), "no source allows every address");
    assert.ok(!strict.get("script-src").includes("data:"));
    assert.deepEqual(strict.get("object-src"), ["'none'"]);
    assert.deepEqual(strict.get("base-uri"), ["'self'"]);
    assert.deepEqual(strict.get("frame-ancestors"), ["'none'"]);
});

test("each page gets the strict policy plus exactly what it needs", () => {
    const strict = policyAt("/login");
    for (const [page, { paths, needs }] of Object.entries(PAGES)) {
        const expected = new Map([...strict].map(([directive, sources]) => [directive, [...sources]]));
        for (const need of needs) {
            for (const [directive, sources] of Object.entries(ADDS[need])) {
                let list = expected.get(directive);
                if (sources.includes("https:")) list = list.filter((source) => !COVERED_BY_HTTPS.includes(source));
                expected.set(directive, [...list, ...sources]);
            }
        }
        for (const path of paths) {
            const actual = policyAt(path);
            assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), `${page} at ${path}: directives`);
            for (const [directive, sources] of expected) {
                assert.deepEqual([...actual.get(directive)].sort(), [...sources].sort(), `${page} at ${path}: ${directive}`);
            }
        }
    }
});

test("every inline script in a page is allowed by hash in that page's policy", () => {
    for (const [page, { paths }] of Object.entries(PAGES)) {
        const html = readFileSync(join(ROOT, page), "utf8");
        const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
        for (const path of paths) {
            for (const script of scripts) assert.ok(policyAt(path).get("script-src").includes(sha256(script)), `${page} at ${path}: inline script ${sha256(script)}`);
        }
    }
});

test("_headers is read the way Cloudflare applies it", () => {
    const rules = parseHeaders(`
# comment
/*
  A: one
  C: wide
/assets/*
  A: two
/assets/model.bin
  ! C
  C: narrow
/movies/:title
  B: movie
`);
    assert.deepEqual(headersFor("/assets/x.png", rules), { a: "one, two", c: "wide" });
    assert.deepEqual(headersFor("/assets/model.bin", rules), { a: "one, two", c: "narrow" });
    assert.deepEqual(headersFor("/movies/up", rules), { a: "one", c: "wide", b: "movie" });
    assert.deepEqual(headersFor("/movies/up/extra", rules), { a: "one", c: "wide" });
    assert.throws(() => parseHeaders("  A: no path"), /before any path/);
});

test("a deployed page's policy is compared with _headers, reporting address aside", () => {
    const expected = headersFor("/estudio")[CSP];
    const url = "https://preview.example.pages.dev/estudio";
    assert.equal(policyProblem(url, { [CSP]: `${expected}; report-uri /r` }), null);
    assert.match(policyProblem(url, {}), /no content-security-policy header/);
    assert.match(policyProblem(url, { [CSP_REPORT_ONLY]: expected }), /unexpected content-security-policy-report-only header/);
    assert.match(policyProblem(url, { [CSP]: `${headersFor("/login")[CSP]}, ${expected}` }), /2 policies in content-security-policy, joined with a comma/);
    assert.match(policyProblem(url, { [CSP]: expected.replace("'unsafe-eval' ", "") }), /differs from _headers/);
    assert.match(policyProblem(url, { [CSP]: expected, [CSP_REPORT_ONLY]: expected }), /unexpected content-security-policy-report-only header/);
});
