// Serves a folder for the browser tests. For the site itself it sends the headers _headers gives each path,
// Content-Security-Policy included, and collects the policy's violation reports in `reports`.
// CSP_MODE=enforce sends a report-only policy as an enforced one, to rehearse switching on a policy rolled out
// in report-only mode.
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { CSP, CSP_REPORT_ONLY, headersFor, ROOT } from "./headers.mjs";

const TYPES = {
    ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
    ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".gif": "image/gif"
};
const REPORTS = "/__csp-report";
// Whether the pages get an enforced policy: _headers says so, or CSP_MODE=enforce.
export const ENFORCE = process.env.CSP_MODE === "enforce" || Boolean(headersFor("/")[CSP]);

// `root` is the site by default. `overrides` replaces files by path, for stand-ins like a signed-in account.
export function serveSite({ root = ROOT, overrides = {}, headers = root === ROOT } = {}) {
    const reports = [];
    const server = createServer((request, response) => {
        const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
        if (path === REPORTS && request.method === "POST") {
            let body = "";
            request.on("data", (chunk) => { body += chunk; });
            request.on("end", () => {
                try {
                    reports.push(JSON.parse(body)["csp-report"]);
                } catch {
                    reports.push({ "effective-directive": "unreadable report", "blocked-uri": body.slice(0, 80) });
                }
                response.writeHead(204).end();
            });
            return;
        }
        const sent = headers ? sentHeaders(path, `${site.url}${REPORTS}`) : {};
        if (Object.hasOwn(overrides, path)) return response.writeHead(200, { ...sent, "content-type": "text/javascript" }).end(overrides[path]);
        const file = normalize(join(root, path.endsWith("/") ? `${path}index.html` : path));
        if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) return response.writeHead(404, sent).end();
        response.writeHead(200, { ...sent, "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
        createReadStream(file).pipe(response);
    });
    const site = { server, reports, url: "" };
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
        site.url = `http://127.0.0.1:${server.address().port}`;
        resolve(site);
    }));
}

function sentHeaders(path, reportUrl) {
    const headers = headersFor(path);
    const name = headers[CSP] ? CSP : headers[CSP_REPORT_ONLY] ? CSP_REPORT_ONLY : null;
    if (name) {
        const policy = headers[name];
        delete headers[name];
        headers[ENFORCE ? CSP : name] = `${policy}; report-uri ${reportUrl}`;
    }
    return headers;
}

// Reports arrive a moment after the violation. Waits for the ones `match` picks, and takes them out of `reports`.
export async function takeReports(site, match, { count = 1, timeout = 5000 } = {}) {
    const deadline = Date.now() + timeout;
    while (site.reports.filter(match).length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise((resolve) => setTimeout(resolve, 300)); // the same violation, repeated by a re-render, may still be on its way
    const taken = site.reports.filter(match);
    site.reports.splice(0, site.reports.length, ...site.reports.filter((report) => !match(report)));
    return taken;
}

// Gives late reports time to arrive, then lists every one as "directive blocked-uri on page".
export async function unexpectedReports(site) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return site.reports.map((report) => `${report["effective-directive"] ?? report["violated-directive"]} ${report["blocked-uri"]} on ${report["document-uri"]}`);
}
