// Two tablets, one student, in a real browser against the Firestore emulator:
// `npm run test:sync` in this folder. Each tablet is its own browser context, so its own storage.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIREBASE_BUILDS = fileURLToPath(new URL("node_modules/firebase/", import.meta.url));
const TYPES = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const PROJECT = "demo-encoder";
const COPY = "Meu Site (cópia de conflito)";
const CODEMIRROR = "/js/codemirror.js";
const [HOST, PORT] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":");

// The Firebase version the site loads; the builds come from the npm package of the same version.
const FIREBASE_VERSION = /firebasejs\/([\d.]+)\//.exec(readFileSync(new URL("../js/firebase.js", import.meta.url), "utf8"))[1];

const AUTH_STUB = `export async function requireUser() { return { uid: "ana" }; }`;
// The site's Firebase module, pointed at the emulator and signed in as "ana".
const FIREBASE_STUB = `
import { initializeApp } from "https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js";
import { connectFirestoreEmulator, getFirestore } from "https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore-lite.js";
export { collection, doc, getDoc, getDocs, increment, runTransaction, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore-lite.js";
const app = initializeApp({ projectId: "${PROJECT}" });
export const db = getFirestore(app);
connectFirestoreEmulator(db, "${HOST}", ${PORT}, { mockUserToken: { sub: "ana" } });
export const auth = { currentUser: { uid: "ana" } };`;

let browser;
let site;
let env;

before(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") } });
    browser = await chromium.launch();
    site = await new Promise((resolve) => {
        const overrides = { "/js/auth.js": AUTH_STUB, "/js/firebase.js": FIREBASE_STUB };
        const server = createServer((request, response) => {
            const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
            if (overrides[path]) return response.writeHead(200, { "content-type": "text/javascript" }).end(overrides[path]);
            const file = normalize(join(ROOT, path));
            if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) return response.writeHead(404).end();
            response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
            createReadStream(file).pipe(response);
        });
        server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
    });
});
beforeEach(() => env.clearFirestore());
after(async () => {
    await browser?.close();
    site?.server.close();
    await env?.cleanup();
});

// A tablet: its own browser context, with Firebase served from the npm package.
async function tablet() {
    const context = await browser.newContext();
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ body: "" }));
    await context.route("https://www.gstatic.com/firebasejs/**", (route) => route.fulfill({
        contentType: "text/javascript",
        body: readFileSync(join(FIREBASE_BUILDS, new URL(route.request().url()).pathname.split("/").pop()))
    }));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    if (process.env.DEBUG_SYNC) page.on("console", (message) => console.log(`[${message.type()}]`, message.text()));
    await page.goto(`${site.url}/estudio.html`);
    return { context, page, errors };
}

const savedToAccount = (page) => page.locator("#save-state", { hasText: "Salvo na sua conta" }).waitFor({ timeout: 15000 });
const projectNames = async (page) => (await page.locator("#project-list strong").allTextContents()).sort();
const editorText = (page) => page.locator(".cm-editor").evaluate(async (element, url) =>
    (await import(url)).EditorView.findFromDOM(element).state.doc.toString(), CODEMIRROR);

async function replaceInEditor(page, from, to) {
    await page.locator(".cm-editor").evaluate(async (element, [from, to, url]) => {
        const view = (await import(url)).EditorView.findFromDOM(element);
        const at = view.state.doc.toString().indexOf(from);
        view.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
    }, [from, to, CODEMIRROR]);
}

async function openSite(page, name) {
    await page.locator("#projects:not([hidden])").waitFor();
    const exact = new RegExp(`^${name.replace(/[()]/g, "\\$&")}$`);
    await page.locator(".project-open").filter({ has: page.locator("strong", { hasText: exact }) }).click();
    await page.locator("#workspace:not([hidden])").waitFor();
    await page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();
}

test("two tablets edit the same revision: the first edit stays, the second is kept as a conflict copy, also after a reload", async () => {
    const a = await tablet();
    const b = await tablet();

    // Tablet A creates the site; it reaches the account.
    await a.page.locator("#new-project").click();
    await a.page.locator("#dialog input[type=text]").fill("Meu Site");
    await a.page.locator("#dialog-confirm").click();
    await savedToAccount(a.page);

    // Tablet B opens Estúdio and finds it there.
    await b.page.reload();
    await b.page.locator(".project-open", { hasText: "Meu Site" }).waitFor({ timeout: 15000 });
    await openSite(b.page, "Meu Site");
    await savedToAccount(b.page);
    await a.page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();

    // Both edit the same revision; A saves first.
    await replaceInEditor(a.page, "Bem-vindo ao meu site!", "Editado no tablet A");
    await savedToAccount(a.page);
    await replaceInEditor(b.page, "Bem-vindo ao meu site!", "Editado no tablet B");

    // B learns the project changed; its edit opens as the conflict copy.
    await b.page.locator("#project-name", { hasText: COPY }).waitFor({ timeout: 15000 });
    await b.page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();
    assert.match(await editorText(b.page), /Editado no tablet B/);
    assert.match(await b.page.locator("#bit .mascot-bubble").textContent(), /mudado em outro aparelho/);
    await savedToAccount(b.page);

    // After a reload, both tablets have both sites, each with its own text.
    for (const { page } of [a, b]) {
        await page.goto(`${site.url}/estudio.html`);
        await page.locator(".project-open", { hasText: "cópia de conflito" }).waitFor({ timeout: 15000 });
        assert.deepEqual(await projectNames(page), ["Meu Site", COPY]);
        await openSite(page, "Meu Site");
        assert.match(await editorText(page), /Editado no tablet A/);
        assert.doesNotMatch(await editorText(page), /tablet B/);
        await page.locator("#to-projects").click();
        await openSite(page, COPY);
        assert.match(await editorText(page), /Editado no tablet B/);
        await page.locator("#to-projects").click();
    }

    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.context.close();
    await b.context.close();
});

test("a site deleted on one tablet disappears from the other after a reload", async () => {
    const a = await tablet();
    const b = await tablet();
    await a.page.locator("#new-project").click();
    await a.page.locator("#dialog input[type=text]").fill("Para Apagar");
    await a.page.locator("#dialog-confirm").click();
    await savedToAccount(a.page);
    await b.page.reload();
    await b.page.locator(".project-open", { hasText: "Para Apagar" }).waitFor({ timeout: 15000 });

    await a.page.locator("#to-projects").click();
    await a.page.locator(".project-card", { hasText: "Para Apagar" }).locator(".tool").click();
    assert.equal(await a.page.locator("#dialog-text").textContent(),
        "Este site será apagado da sua conta e dos seus outros aparelhos quando houver conexão.");
    await a.page.locator("#dialog-confirm").click();
    assert.deepEqual(await projectNames(a.page), []);
    await a.page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.includes(":project:")), null, { timeout: 15000 });

    await b.page.reload();
    await b.page.locator("#project-empty:not([hidden])").waitFor({ timeout: 15000 });

    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.context.close();
    await b.context.close();
});
