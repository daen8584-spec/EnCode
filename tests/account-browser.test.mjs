// The real account code (js/firebase.js, js/auth.js, the sign-up and login pages, the Estúdio's sync)
// in a browser, against the Auth and Firestore emulators: `npm run test:sync` in this folder.
// The Firebase builds are the npm package of the version js/firebase.js loads, which is byte for byte
// what the site gets from gstatic, so a Firebase upgrade is tested here before students see it.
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
const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099";
const CODEMIRROR = "/js/codemirror.js";

// js/firebase.js as the site has it, with the demo project and the emulators in place of the real ones.
function siteFirebase() {
    const source = readFileSync(join(ROOT, "js/firebase.js"), "utf8");
    const version = /firebasejs\/([\d.]+)\//.exec(source)[1];
    const config = /initializeApp\(\{[\s\S]*?\}\)/;
    assert.match(source, config, "js/firebase.js still sets up the app with initializeApp({...})");
    const [host, port] = FIRESTORE.split(":");
    return source.replace(config, `initializeApp({ apiKey: "demo-key", authDomain: "${PROJECT}.firebaseapp.com", projectId: "${PROJECT}", appId: "demo" })`) + `
import { connectAuthEmulator } from "https://www.gstatic.com/firebasejs/${version}/firebase-auth.js";
import { connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/${version}/firebase-firestore-lite.js";
connectAuthEmulator(auth, "http://${AUTH}", { disableWarnings: true });
connectFirestoreEmulator(db, "${host}", ${port});
`;
}

let browser;
let site;
let env;

before(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") } });
    browser = await chromium.launch();
    const firebase = siteFirebase();
    site = await new Promise((resolve) => {
        const server = createServer((request, response) => {
            const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
            if (path === "/js/firebase.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(firebase);
            const file = normalize(join(ROOT, path));
            if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) return response.writeHead(404).end();
            response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
            createReadStream(file).pipe(response);
        });
        server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
    });
});
beforeEach(async () => {
    await env.clearFirestore();
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
});
after(async () => {
    await browser?.close();
    site?.server.close();
    await env?.cleanup();
});

// A device: its own browser context, so its own saved sign-in, with Firebase from the npm package.
async function device() {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ body: "" }));
    await context.route("https://www.gstatic.com/firebasejs/**", (route) => route.fulfill({
        contentType: "text/javascript",
        body: readFileSync(join(FIREBASE_BUILDS, new URL(route.request().url()).pathname.split("/").pop()))
    }));
    const errors = [];
    const watch = (page) => {
        page.on("pageerror", (error) => errors.push(error.message));
        if (process.env.DEBUG_SYNC) page.on("console", (message) => console.log(`[${message.type()}]`, message.text()));
        return page;
    };
    context.on("page", watch);
    return { context, page: await context.newPage(), errors };
}

const STUDENT = { name: "Ana", email: "ana@example.com", password: "gato-pula-alto" };

async function signUp(page) {
    await page.goto(`${site.url}/signup.html`);
    await page.locator("#name").fill(STUDENT.name);
    await page.locator("#email").fill(STUDENT.email);
    await page.locator("#password").fill(STUDENT.password);
    await page.locator("#confirm").fill(STUDENT.password);
    await page.locator('input[name="terms"]').check();
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/dashboard/);
}

const onDashboard = (page) => page.locator("#greeting", { hasText: "Olá, Ana!" }).waitFor({ timeout: 15000 });

test("a student stays signed in after a reload, in a new tab, and after signing in again", async () => {
    const { context, page, errors } = await device();
    await signUp(page);
    await onDashboard(page);

    await page.reload();
    await onDashboard(page);
    assert.match(page.url(), /dashboard/, "a reload keeps the student signed in");

    const tab = await context.newPage();
    await tab.goto(`${site.url}/dashboard.html`);
    await onDashboard(tab);
    await tab.close();

    // Visiting the login page while signed in goes straight back to the dashboard.
    await page.goto(`${site.url}/login.html`);
    await page.waitForURL(/dashboard/);

    await page.locator("#welcome-skip").click();
    await page.locator("#sign-out").click();
    await page.waitForURL(/login/);
    await page.goto(`${site.url}/dashboard.html`);
    await page.waitForURL(/login/); // signed out stays signed out

    await page.locator("#email").fill(STUDENT.email);
    await page.locator("#password").fill(STUDENT.password);
    await page.locator('button[type="submit"]').click();
    await onDashboard(page);
    await page.reload();
    await onDashboard(page);

    // The progress document was created in the account and belongs to this student.
    const uid = await page.evaluate(async () => (await import("/js/firebase.js")).auth.currentUser.uid);
    await env.withSecurityRulesDisabled(async (admin) => {
        assert.ok((await admin.firestore().doc(`users/${uid}`).get()).exists, "the student's progress is in the account");
    });
    assert.deepEqual(errors, []);
    await context.close();
});

test("a save whose reply is lost reaches the account once, and the next edit saves normally", async () => {
    const { context, page, errors } = await device();
    await signUp(page);
    await onDashboard(page);
    const uid = await page.evaluate(async () => (await import("/js/firebase.js")).auth.currentUser.uid);

    // The first save of a project reaches the emulator, but its reply never reaches the browser.
    let lost = 0;
    await context.route(`http://${FIRESTORE}/**`, async (route) => {
        const request = route.request();
        if (!lost && request.method() === "POST" && /:commit/.test(request.url()) && request.postData()?.includes("/projects/")) {
            lost++;
            await route.fetch(); // the write lands
            return route.abort("connectionreset");
        }
        return route.continue();
    });

    await page.goto(`${site.url}/estudio.html`);
    await page.locator("#new-project").click();
    await page.locator("#dialog input[type=text]").fill("Meu Site");
    await page.locator("#dialog-confirm").click();
    await page.locator("#workspace:not([hidden])").waitFor();
    await page.locator("#save-state", { hasText: "Salvo na sua conta" }).waitFor({ timeout: 20000 });
    assert.equal(lost, 1, "one reply was lost on the way");

    const account = async () => {
        let found;
        await env.withSecurityRulesDisabled(async (admin) => {
            const projects = await admin.firestore().collection(`users/${uid}/projects`).get();
            found = projects.docs.map((snapshot) => ({ name: snapshot.data().name, revision: snapshot.data().revision, deleted: Boolean(snapshot.data().deleted) }));
        });
        return found;
    };
    assert.deepEqual(await account(), [{ name: "Meu Site", revision: 1, deleted: false }], "saved once, with no conflict copy");

    await page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();
    await page.locator(".cm-editor").evaluate(async (element, url) => {
        const view = (await import(url)).EditorView.findFromDOM(element);
        view.dispatch({ changes: { from: 0, insert: "<!-- olá -->\n" } });
    }, CODEMIRROR);
    await page.waitForFunction(() => document.querySelector("#save-state").textContent !== "Salvo na sua conta");
    await page.locator("#save-state", { hasText: "Salvo na sua conta" }).waitFor({ timeout: 20000 });
    assert.deepEqual(await account(), [{ name: "Meu Site", revision: 2, deleted: false }], "the next edit is an ordinary save");
    assert.equal(await page.locator("#project-list strong", { hasText: "cópia" }).count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
});
