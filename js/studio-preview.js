// Builds the document shown in Estúdio Web's preview for one page of a project.
// Stylesheets from the project are put inline, images point at their bundled files or carry their own data, and links
// between pages are reported to the editor, which then shows that page. Paths resolve the way they
// do on a real server, so what works here works in the downloaded site too.
import { extensionOf, imageSource, resolve } from "./studio-project.js";

const URL_IN_CSS = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
const IMPORT_IN_CSS = /@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?\s*;/g;

// The only script that runs in the preview: it sends link clicks to the editor and, when the page
// was opened at a #part, scrolls to it. Its text never changes, so estudio.html's Content-Security-Policy
// allows it by hash (the preview inherits that policy); the preview's own policy allows it by nonce.
// Students' own scripts are blocked by both.
export const NAVIGATION = `
(() => {
    const target = document.currentScript.dataset.scrollTo;
    if (target) document.getElementById(target)?.scrollIntoView();
    document.addEventListener("click", (event) => {
        const link = event.target.closest("a[href]");
        if (!link || event.defaultPrevented) return;
        const page = link.dataset.studioPage;
        if (page !== undefined) {
            event.preventDefault();
            parent.postMessage({ studio: "open", path: page, hash: link.dataset.studioHash || "" }, "*");
        } else if (!link.getAttribute("href").startsWith("#")) {
            event.preventDefault();
            parent.postMessage({ studio: "blocked", href: link.getAttribute("href") }, "*");
        }
    });
    document.addEventListener("submit", (event) => event.preventDefault());
})();
`;

function safeDecode(text) {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

export function previewDocument(project, pagePath, { origin, hash = "" }) {
    const assetUrl = (entry) => imageSource(entry, origin);
    const imageAt = (from, href) => {
        const target = resolve(from, href);
        const entry = target && project.entries[target.path];
        return entry?.type === "image" ? assetUrl(entry) : null;
    };
    const cssUrls = (css, from) => css.replace(URL_IN_CSS, (match, quote, href) => {
        const url = imageAt(from, href);
        return url ? `url("${url}")` : match;
    });
    // Puts @import-ed project stylesheets in place, once each.
    const inlineCss = (css, from, seen) => cssUrls(css, from).replace(IMPORT_IN_CSS, (match, quote, href) => {
        const target = resolve(from, href);
        const entry = target && project.entries[target.path];
        if (entry?.type !== "file" || extensionOf(target.path) !== "css" || seen.has(target.path)) return match;
        seen.add(target.path);
        return inlineCss(entry.text, target.path, seen);
    });

    const page = project.entries[pagePath];
    const doc = new DOMParser().parseFromString(page?.type === "file" ? page.text : "", "text/html");

    for (const link of doc.querySelectorAll("link[href]")) {
        // Browsers apply "alternate stylesheet" links only when the visitor picks them, so they stay as they are.
        if (!/\bstylesheet\b/i.test(link.rel) || /\balternate\b/i.test(link.rel)) continue;
        const target = resolve(pagePath, link.getAttribute("href"));
        const entry = target && project.entries[target.path];
        if (entry?.type !== "file" || extensionOf(target.path) !== "css") continue;
        const style = doc.createElement("style");
        style.dataset.studioFile = target.path;
        if (link.media) style.media = link.media; // a print-only stylesheet stays print-only
        style.textContent = inlineCss(entry.text, target.path, new Set([target.path]));
        link.replaceWith(style);
    }
    for (const style of doc.querySelectorAll("style:not([data-studio-file])")) {
        style.textContent = inlineCss(style.textContent, pagePath, new Set());
    }
    for (const element of doc.querySelectorAll("[style]")) {
        element.setAttribute("style", cssUrls(element.getAttribute("style"), pagePath));
    }
    for (const element of doc.querySelectorAll("img[src], source[src], input[src]")) {
        const url = imageAt(pagePath, element.getAttribute("src"));
        if (url) element.setAttribute("src", url);
    }
    for (const link of doc.querySelectorAll("a[href]")) {
        if (link.getAttribute("href").startsWith("#")) continue; // a part of this page: the browser handles it
        const target = resolve(pagePath, link.getAttribute("href"));
        if (target && project.entries[target.path]?.type === "file" && extensionOf(target.path) === "html") {
            link.dataset.studioPage = target.path;
            link.dataset.studioHash = target.hash;
        }
    }

    const nonce = crypto.randomUUID().replace(/-/g, "");
    const policy = doc.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = [
        "default-src 'none'",
        `img-src ${origin} data: https:`,
        "style-src 'unsafe-inline' https:",
        "font-src https: data:",
        `script-src 'nonce-${nonce}'`
    ].join("; ");
    doc.head.prepend(policy);
    const script = doc.createElement("script");
    script.setAttribute("nonce", nonce);
    if (hash) script.dataset.scrollTo = safeDecode(hash.slice(1));
    script.textContent = NAVIGATION;
    doc.body.append(script);

    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}
