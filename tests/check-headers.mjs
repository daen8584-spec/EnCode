// Checks that a deployment sends the headers _headers gives each page, at every address students use:
//   node check-headers.mjs https://<branch>.<project>.pages.dev
// Each page is requested as /name and as /name.html, redirects followed, and the headers of the page that
// arrives are compared with what _headers says for its final address. Pages must arrive with 200, and an
// unknown address with 404. Exits with 1 if anything differs.
import { readdirSync } from "node:fs";
import { CSP, CSP_REPORT_ONLY, headersFor, policyProblem, ROOT } from "./headers.mjs";

const base = process.argv[2]?.replace(/\/$/, "");
if (!base) {
    console.error("Usage: node check-headers.mjs https://<deployment>");
    process.exit(2);
}

// 404.html is what an unknown address shows; /no-such-page checks it.
const pages = readdirSync(ROOT).filter((name) => name.endsWith(".html") && name !== "404.html").map((name) => name.slice(0, -".html".length));
const paths = ["/", "/no-such-page", ...pages.flatMap((name) => (name === "index" ? ["/index.html"] : [`/${name}`, `/${name}.html`]))];

let failed = 0;
for (const path of paths) {
    const response = await fetch(base + path, { redirect: "follow" });
    const final = new URL(response.url).pathname;
    const received = Object.fromEntries(response.headers);
    const problems = [];
    const status = path === "/no-such-page" ? 404 : 200;
    if (response.status !== status) problems.push(`status ${response.status}, expected ${status}`);
    const policy = policyProblem(response.url, received);
    if (policy) problems.push(policy);
    for (const [name, value] of Object.entries(headersFor(final))) {
        if (name !== CSP && name !== CSP_REPORT_ONLY && received[name] !== value) problems.push(`${name}: got ${received[name] ?? "nothing"}, expected ${value}`);
    }
    const where = final === path ? path : `${path} -> ${final}`;
    console.log(`${problems.length ? "FAIL" : "ok  "} ${response.status} ${where}`);
    for (const problem of problems) console.log(`     ${problem.replace(/\n/g, "\n     ")}`);
    failed += problems.length ? 1 : 0;
}
console.log(failed ? `\n${failed} address(es) do not match _headers.` : "\nEvery address matches _headers.");
process.exitCode = failed ? 1 : 0;
