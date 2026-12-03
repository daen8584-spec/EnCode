// A walk through the whole site in a real browser, the way a student uses it, on a phone, a tablet and
// a laptop: `npm run test:tour` in this folder. Every page is checked for script errors, missing files,
// broken images, sideways scrolling, and buttons or dialogs whose content does not fit. Screenshots of
// every stop go to tests/tour-shots/ to look over.
//
// TOUR_URL=https://encode-2db.pages.dev npm run test:tour runs the same walk on the published site.
// The account is always a stand-in kept in the browser (see ACCOUNT below), so no real account is
// needed and nothing is written to the real database.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = fileURLToPath(new URL("tour-shots/", import.meta.url));
const TYPES = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".json": "application/json", ".woff2": "font/woff2" };

const SCREENS = {
    phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true },
    laptop: { viewport: { width: 1280, height: 800 } }
};

// Stands in for js/firebase.js: the student is signed in when localStorage "tour-user" is set, and the
// documents live in localStorage "tour-db", so progress carries from page to page as on the real site.
const ACCOUNT = `
const read = () => JSON.parse(localStorage.getItem("tour-db") ?? "{}");
const write = (db) => localStorage.setItem("tour-db", JSON.stringify(db));
const signedIn = () => localStorage.getItem("tour-user");
const user = () => signedIn() && {
    uid: "tour", displayName: "Ana", email: "ana@example.com", emailVerified: true, photoURL: null, providerData: [],
    metadata: { creationTime: "Mon, 01 Sep 2026 12:00:00 GMT", lastSignInTime: "Wed, 02 Dec 2026 12:00:00 GMT" },
    reload: async () => {}, getIdToken: async () => "tour"
};
export const auth = { get currentUser() { return user() || null; }, authStateReady: async () => {} };
export const db = {};
export const doc = (_db, ...path) => ({ path: path.join("/") });
export const collection = (_db, ...path) => ({ path: path.join("/") });
export const serverTimestamp = () => new Date().toISOString();
export const increment = (by) => ({ __increment: by });
const merge = (old = {}, data = {}) => {
    const next = { ...old };
    for (const [key, value] of Object.entries(data)) {
        next[key] = value && value.__increment !== undefined ? (old[key] ?? 0) + value.__increment
            : value && typeof value === "object" && !Array.isArray(value) && old[key] && typeof old[key] === "object" ? merge(old[key], value)
            : value;
    }
    return next;
};
const snapshot = (path, data) => ({ id: path.split("/").pop(), exists: () => data !== undefined, data: () => data && structuredClone(data) });
export const getDoc = async (ref) => snapshot(ref.path, read()[ref.path]);
export const getDocs = async (ref) => {
    const all = read();
    const docs = Object.keys(all).filter((path) => path.startsWith(ref.path + "/") && !path.slice(ref.path.length + 1).includes("/"));
    return { docs: docs.map((path) => snapshot(path, all[path])), empty: !docs.length, forEach(fn) { this.docs.forEach(fn); } };
};
export const setDoc = async (ref, data, options) => {
    const all = read();
    all[ref.path] = options?.merge ? merge(all[ref.path], data) : merge({}, data);
    write(all);
};
export const runTransaction = async (_db, work) => work({
    get: getDoc,
    set(ref, data, options) { setDoc(ref, data, options); return this; },
    update(ref, data) { setDoc(ref, data, { merge: true }); return this; },
    delete(ref) { const all = read(); delete all[ref.path]; write(all); return this; }
});
export const updateProfile = async () => {};
export const onAuthStateChanged = (_auth, callback) => { setTimeout(() => callback(user() || null)); return () => {}; };
export const signOut = async () => localStorage.removeItem("tour-user");
const signIn = async () => { localStorage.setItem("tour-user", "1"); return { user: user() }; };
export const signInWithEmailAndPassword = signIn, createUserWithEmailAndPassword = signIn;
export const sendEmailVerification = async () => {}, sendPasswordResetEmail = async () => {};
`;

function serve(root) {
    return new Promise((resolve) => {
        const server = createServer((request, response) => {
            let path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
            if (path.endsWith("/")) path += "index.html";
            const file = normalize(join(root, path));
            if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) return response.writeHead(404).end();
            response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
            createReadStream(file).pipe(response);
        });
        server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
    });
}

let browser;
let site;
let base = process.env.TOUR_URL?.replace(/\/$/, "");
before(async () => {
    rmSync(SHOTS, { recursive: true, force: true });
    mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch();
    if (!base) {
        site = await serve(ROOT);
        base = site.url;
    }
});
after(async () => {
    await browser?.close();
    site?.server.close();
});

// A browser for one screen size, with the stand-in account and a list of everything that went wrong.
async function visit(screen, { signedIn = true, data = null, dark = false } = {}) {
    const context = await browser.newContext({ ...SCREENS[screen], colorScheme: dark ? "dark" : "light" });
    await context.route(/\/js\/firebase\.js$/, (route) => route.fulfill({ contentType: "text/javascript", body: ACCOUNT }));
    await context.addInitScript(([signedIn, data]) => {
        if (window.top !== window) return; // the Estúdio's preview frame has no storage of its own
        if (localStorage.getItem("tour-ready")) return; // only before the first page of the first tab, so progress carries over
        localStorage.clear();
        localStorage.setItem("tour-ready", "1");
        if (signedIn) localStorage.setItem("tour-user", "1");
        if (data) localStorage.setItem("tour-db", JSON.stringify({ "users/tour": data }));
    }, [signedIn, data]);
    const page = await context.newPage();
    const problems = [];
    const origin = new URL(base).origin;
    page.on("pageerror", (error) => problems.push(`script error on ${page.url()}: ${error.message}`));
    page.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = message.text();
        // Fonts come from Google and are not part of the site; a missing one falls back quietly.
        if (/Failed to load resource/.test(text)) return; // reported below with the address
        problems.push(`console error on ${page.url()}: ${text}`);
    });
    page.on("response", (response) => {
        if (response.status() >= 400 && response.url().startsWith(origin)) problems.push(`${response.status()} for ${response.url().slice(origin.length)}`);
    });
    page.on("requestfailed", (request) => {
        if (request.url().startsWith(origin) && !/net::ERR_ABORTED/.test(request.failure()?.errorText ?? "")) {
            problems.push(`could not load ${request.url().slice(origin.length)}: ${request.failure()?.errorText}`);
        }
    });
    return { context, page, problems, screen };
}

// Looks over what is on screen now and saves a screenshot named after the stop.
async function check(tour, stop) {
    const { page, problems, screen } = tour;
    await page.waitForTimeout(400); // let entrance animations settle
    const found = await page.evaluate(() => {
        const out = [];
        const width = document.documentElement.clientWidth;
        const visible = (element) => {
            const box = element.getBoundingClientRect();
            if (!box.width || !box.height) return false;
            const style = getComputedStyle(element);
            return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05;
        };
        const named = (element) => (element.id ? `#${element.id}` : "") || `${element.tagName.toLowerCase()} "${element.textContent.trim().replace(/\s+/g, " ").slice(0, 40)}"`;
        // Inside a row that scrolls sideways on purpose (code tabs, the symbol keys), leaving the edge is fine.
        const scrolls = (element) => {
            for (let node = element.parentElement; node; node = node.parentElement) {
                const style = getComputedStyle(node);
                if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth) return true;
            }
            return false;
        };

        if (document.scrollingElement.scrollWidth > width + 1) out.push(`the page scrolls sideways (${document.scrollingElement.scrollWidth}px wide on a ${width}px screen)`);

        // A value that slipped into the page by mistake, like the word "false" from a condition.
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (/^\s*(false|true|undefined|null|NaN|\[object Object\])\s*$/.test(node.textContent) && node.parentElement && visible(node.parentElement)
                && !node.parentElement.closest("pre, code, textarea, .cm-editor, iframe")) {
                out.push(`stray "${node.textContent.trim()}" shown in ${named(node.parentElement)}`);
            }
        }

        for (const image of document.images) {
            if (visible(image) && image.complete && !image.naturalWidth) out.push(`broken image ${image.getAttribute("src")}`);
        }

        // A label may hang outside a control that has no box of its own (a map node's name under its circle,
        // Bit standing on his button); text that runs out of a filled or outlined button is a fault.
        const boxed = (style) => style.backgroundColor.match(/[\d.]+/g)?.[3] !== "0" && style.backgroundColor !== "transparent"
            || parseFloat(style.borderLeftWidth) > 0 || style.backgroundImage !== "none";
        const controls = [...document.querySelectorAll("button, a.button, .nav-link, .hud-chip, .st-button, select")].filter(visible);
        for (const control of controls) {
            const style = getComputedStyle(control);
            if (control.scrollWidth > control.clientWidth + 2 && style.textOverflow !== "ellipsis" && boxed(style)) {
                out.push(`text does not fit in ${named(control)} (${control.scrollWidth}px in ${control.clientWidth}px)`);
            }
            const box = control.getBoundingClientRect();
            if ((box.right > width + 1 || box.left < -1) && !scrolls(control)) out.push(`${named(control)} goes past the edge of the screen`);
        }

        // Bit's speech bubbles have to be readable: on screen, not cut by an edge.
        // Behind an open dialog only the dialog counts, and a bubble scrolled out of view is not cut.
        const modal = document.querySelector("dialog[open]");
        for (const bubble of (modal ?? document).querySelectorAll(".mascot-bubble")) {
            if (!visible(bubble)) continue;
            if (bubble.getBoundingClientRect().bottom < 0) continue;
            const box = bubble.getBoundingClientRect();
            if (box.top < -1 || box.left < -1 || box.right > width + 1) out.push(`Bit's bubble "${bubble.textContent.trim().slice(0, 30)}" is cut off by the edge of the screen`);
        }

        for (const dialog of document.querySelectorAll("dialog[open]")) {
            const frame = dialog.getBoundingClientRect();
            if (frame.left < -1 || frame.right > width + 1) out.push(`dialog ${named(dialog)} is wider than the screen`);
            for (const element of dialog.querySelectorAll("button, a, input, p, h2, pre")) {
                if (!visible(element)) continue;
                const box = element.getBoundingClientRect();
                if (box.left < frame.left - 1 || box.right > frame.right + 1) out.push(`${named(element)} sticks out of dialog ${named(dialog)}`);
            }
        }
        return out;
    });
    problems.push(...found.map((problem) => `${stop}: ${problem}`));
    await page.screenshot({ path: join(SHOTS, `${screen}-${stop}.png`), fullPage: !(await page.locator("dialog[open]").count()) });
}

function finish(tour) {
    const unique = [...new Set(tour.problems)];
    assert.deepEqual(unique, [], `On the ${tour.screen}:\n  ${unique.join("\n  ")}`);
}

// The first Python aula, answered right: the teaching card, then a choice, a blank and a line of code.
async function playFirstAula(tour) {
    const { page } = tour;
    const answers = { choice: "Mostra algo na tela", blank: "print", code: 'print("Olá, mundo!")' };
    await lessonReady(page);
    await check(tour, "lesson-start");
    const action = page.locator("#action");
    for (let turn = 0; turn < 20 && !(await page.locator("#celebration[open]").count()); turn++) {
        const blank = page.locator("#step input.is-code");
        const code = page.locator("#step textarea.code-input");
        const choice = page.locator("#step .option", { hasText: answers.choice });
        if (await blank.count() && !(await blank.inputValue())) await blank.fill(answers.blank);
        else if (await code.count() && !(await code.inputValue())) await code.fill(answers.code);
        else if (await choice.count() && await choice.getAttribute("aria-pressed") !== "true" && await action.isDisabled()) await choice.click();
        await action.waitFor({ state: "visible" });
        await page.waitForFunction(() => !document.querySelector("#action").disabled, null, { timeout: 15000 });
        if ((await action.textContent()).trim() === "Verificar") await check(tour, `lesson-turn-${turn + 1}`);
        await action.click();
        await page.waitForTimeout(500);
        const feedback = page.locator("#feedback:not([hidden])");
        if (await feedback.count()) {
            assert.doesNotMatch(await feedback.getAttribute("class") ?? "", /is-wrong/, `the right answer was marked wrong: ${await page.locator("#feedback-detail").textContent()}`);
        }
    }
    await page.locator("#celebration[open]").waitFor();
    await check(tour, "lesson-done");
}

// The end of an aula: the same word in the heading and on the button, and Bit saying what was learned.
async function assertAulaDone(page, button) {
    const card = page.locator("#celebration[open]");
    await card.locator(".mascot-bubble:not([hidden])", { hasText: "mensagem na tela!" }).waitFor();
    assert.deepEqual({
        heading: (await card.locator("#celebration-title").textContent()).trim(),
        button: (await card.locator("#next").textContent()).trim(),
        bit: (await card.locator(".mascot-bubble").textContent()).trim()
    }, { heading: "Aula concluída!", button, bit: "Você usou print() para mostrar uma mensagem na tela!" });
}

const lessonReady = (page) => page.waitForFunction(() => document.querySelector("#title")?.textContent !== "Carregando...");

const today = () => new Date().toLocaleDateString("en-CA");
const STUDENT = () => ({
    xp: 140, streak: 3, lastPlayed: today(), completedLessons: ["py-1", "py-2", "py-3", "html-1"], mistakes: [], onboarded: true,
    today: { date: today(), mission: "review", xp: 0, lessons: 0, reviews: 0 }
});

for (const screen of Object.keys(SCREENS)) {
    test(`${screen}: the public pages`, async () => {
        const tour = await visit(screen, { signedIn: false });
        for (const [path, stop] of [["/", "home"], ["/login.html", "login"], ["/signup.html", "signup"], ["/404.html", "not-found"]]) {
            await tour.page.goto(base + path);
            await tour.page.waitForLoadState("networkidle");
            await check(tour, stop);
        }
        await tour.context.close();
        finish(tour);
    });

    test(`${screen}: a new student takes the welcome tour and the first lesson`, async () => {
        const tour = await visit(screen);
        const { page } = tour;
        await page.goto(`${base}/dashboard.html`);
        const welcome = page.locator("#welcome");
        await welcome.waitFor();
        const steps = await welcome.locator(".welcome-step").count();
        for (let step = 0; step < steps; step++) {
            await check(tour, `tour-${step + 1}`);
            if (step < steps - 1) await page.locator("#welcome-next").click();
        }
        assert.equal(await page.locator("#welcome-next").textContent(), "Começar primeira aula");
        assert.match(await welcome.locator(".welcome-step:not([hidden]) p").textContent(), /print\("Oi"\)/);
        await page.locator("#welcome-next").click();
        await page.waitForURL(/lesson(\.html)?\?id=py-1/); // Cloudflare drops the .html

        await playFirstAula(tour);
        // Today's mission was this first aula, so the card sends the student to open the chest.
        await assertAulaDone(page, "Abrir baú");

        await tour.context.close();
        finish(tour);
    });

    test(`${screen}: a returning student uses every part of the dashboard`, async () => {
        const tour = await visit(screen, { data: STUDENT() });
        const { page } = tour;
        await page.goto(`${base}/dashboard.html#home`);
        await page.locator("#greeting", { hasText: "Ana" }).waitFor();
        await check(tour, "dashboard-home");

        // Tapping Bit gives a tip in his bubble.
        await page.locator("#hero-mascot").click();
        await page.locator("#hero-mascot .mascot-bubble:not([hidden])").waitFor();
        await check(tour, "dashboard-tip");

        await page.goto(`${base}/dashboard.html#lessons`);
        await check(tour, "dashboard-tracks");

        await page.goto(`${base}/dashboard.html#glossary`);
        await page.locator("#glossary .word").first().waitFor();
        await page.locator("#glossary-search").fill("print");
        assert.ok(await page.locator("#glossary .word", { hasText: "print" }).count(), "the dictionary finds print");
        await check(tour, "dashboard-dictionary");

        await page.goto(`${base}/dashboard.html#editor`);
        await page.locator("#code").fill('print("Oi, Ana")');
        await page.locator("#run").click();
        await page.locator("#output", { hasText: "Oi, Ana" }).waitFor({ timeout: 20000 });
        await check(tour, "dashboard-editor");
        await page.locator("#clear").click();
        assert.equal(await page.locator("#code").inputValue(), "", "Limpar tudo clears the code");
        assert.equal(await page.locator("#output").textContent(), "", "Limpar tudo clears the output");

        await page.goto(`${base}/dashboard.html#profile`);
        await check(tour, "dashboard-profile");

        await page.goto(`${base}/lessons.html?track=python`);
        await page.waitForLoadState("networkidle");
        await check(tour, "map");

        // Replaying an aula when today's mission is something else: the card points to the next aula.
        await page.goto(`${base}/lesson.html?id=py-1`);
        await playFirstAula(tour);
        await assertAulaDone(page, "Próxima aula");
        await tour.context.close();
        finish(tour);
    });

    test(`${screen}: the daily chest opens and closes`, async () => {
        // Today's mission already done, as after a lesson: the chest is ready.
        const data = { ...STUDENT(), today: { date: today(), mission: "xp", xp: 40, lessons: 2, reviews: 1 } };
        const tour = await visit(screen, { data });
        const { page } = tour;
        await page.goto(`${base}/dashboard.html#home`);
        await page.locator("#greeting", { hasText: "Ana" }).waitFor();
        await page.locator("#chest-button").evaluate((button) => button.scrollIntoView({ block: "center" }));
        await page.locator("#chest-button").click({ force: true }); // it keeps wiggling while it waits
        await page.locator("#chest-dialog[open] #chest-close:not([hidden])").waitFor({ timeout: 10000 });
        assert.match(await page.locator("#chest-reward").textContent(), /XP/);
        assert.equal((await page.locator("#chest-close").textContent()).trim(), "Voltar ao painel");
        await check(tour, "chest");
        await page.locator("#chest-close").click();
        await page.locator("#mission-hint", { hasText: "Baú aberto" }).waitFor();
        await tour.context.close();
        finish(tour);
    });

    test(`${screen}: the Estúdio opens and makes a site`, async () => {
        const tour = await visit(screen);
        const { page } = tour;
        await page.goto(`${base}/estudio.html`);
        await page.locator("#new-project").click();
        await page.locator("#dialog input[type=text]").fill("Meu Site");
        await check(tour, "studio-new");
        await page.locator("#dialog-confirm").click();
        await page.locator("#workspace:not([hidden])").waitFor();
        await check(tour, "studio-code");
        if (screen !== "laptop") await page.locator('.pane-tabs [data-pane="result"]').click();
        await page.frameLocator("#preview").locator("h1").waitFor();
        await check(tour, "studio-result");
        await page.locator("#bit-open").click();
        await check(tour, "studio-bit");
        await tour.context.close();
        finish(tour);
    });
}

test("tablet at night: dashboard, tour and lesson", async () => {
    const tour = await visit("tablet", { dark: true });
    const { page } = tour;
    await page.goto(`${base}/dashboard.html`);
    await page.locator("#welcome").waitFor();
    await check(tour, "night-tour");
    await page.locator("#welcome-skip").click();
    await check(tour, "night-dashboard");
    await page.goto(`${base}/lesson.html?id=py-1`);
    await lessonReady(page);
    await check(tour, "night-lesson");
    await tour.context.close();
    finish(tour);
});

test("the theme picked in Perfil holds on every page from the first paint, the valley included", async () => {
    const tour = await visit("tablet", { data: STUDENT() });
    const { context, page } = tour;
    // Notes the theme at the moment the page's first stylesheet arrives, before anything is drawn.
    await context.addInitScript(() => {
        new MutationObserver((changes, observer) => {
            if (!document.querySelector('link[rel="stylesheet"]')) return;
            window.themeAtFirstStyle = document.documentElement.dataset.theme ?? "system";
            observer.disconnect();
        }).observe(document, { childList: true, subtree: true });
    });
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const isDark = (color) => color.match(/\d+/g).slice(0, 3).reduce((sum, value) => sum + Number(value), 0) < 3 * 100;
    const sky = () => page.locator("#view-home .hero-scene").evaluate((canvas) => [...canvas.getContext("2d").getImageData(4, 4, 1, 1).data].slice(0, 3).join(","));

    await page.goto(`${base}/dashboard.html#home`);
    await page.locator("#greeting", { hasText: "Ana" }).waitFor();
    await page.waitForTimeout(600);
    const daySky = await sky();
    assert.ok(!isDark(await background()), "the device is light, so the site starts light");

    await page.goto(`${base}/dashboard.html#profile`);
    assert.equal(await page.locator('#theme-form input[value="system"]').isChecked(), true, "Sistema is the default");
    await page.locator("#theme-form label", { hasText: "Escuro" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    assert.ok(isDark(await background()), "Escuro darkens the page at once");
    assert.equal(await page.evaluate(() => document.querySelector('meta[name="theme-color"]').content), "#24264d", "and the title bar with it");
    await check(tour, "theme-dark-profile");

    // Another tab follows; a new page starts dark.
    const other = await context.newPage();
    await other.goto(`${base}/lessons.html?track=python`);
    await page.goto(`${base}/dashboard.html#home`);
    await page.reload(); // only the hash changed, so load the page anew
    await page.locator("#greeting", { hasText: "Ana" }).waitFor();
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.themeAtFirstStyle), "dark", "dark before the first stylesheet");
    assert.notEqual(await sky(), daySky, "Bit's valley turns to night with the interface");
    await check(tour, "theme-dark-home");
    for (const path of ["/lesson.html?id=py-1", "/estudio.html", "/login.html"]) {
        await page.goto(base + path);
        assert.equal(await page.evaluate(() => window.themeAtFirstStyle), "dark", `${path} starts dark`);
        assert.ok(isDark(await background()), `${path} is dark`);
    }

    // Claro stays light on a dark device; Sistema follows it. The other tab follows each change.
    await page.goto(`${base}/dashboard.html#profile`);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator("#theme-form label", { hasText: "Claro" }).click();
    assert.ok(!isDark(await background()), "Claro stays light on a dark device");
    assert.equal(await page.evaluate(() => document.querySelector('meta[name="theme-color"]').content), "#f4f7fc", "the title bar too");
    await other.waitForFunction(() => document.documentElement.dataset.theme === "light");
    await page.locator("#theme-form label", { hasText: "Sistema" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined);
    assert.ok(isDark(await background()), "Sistema follows the dark device");
    await other.waitForFunction(() => document.documentElement.dataset.theme === undefined);
    await context.close();
    finish(tour);
});

test("the browser's title bar matches the top of each page, in the light and dark themes", async () => {
    const pages = [["/", false], ["/login.html", false], ["/signup.html", false], ["/404.html", false], ["/estilo.html", false],
        ["/dashboard.html#home", true], ["/lessons.html?track=python", true], ["/lesson.html?id=py-1", true], ["/estudio.html", true]];
    const hex = (rgb) => rgb.map((value) => value.toString(16).padStart(2, "0")).join("");
    const problems = [];
    for (const [screen, dark] of [["phone", false], ["phone", true], ["laptop", false], ["laptop", true]]) {
        for (const [path, signedIn] of pages) {
            const tour = await visit(screen, { signedIn, data: signedIn ? STUDENT() : null, dark });
            const { page } = tour;
            await page.goto(base + path);
            await page.waitForLoadState("networkidle");
            await page.waitForTimeout(500);
            const bar = await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.content);
            const width = page.viewportSize().width;
            const pixel = await page.screenshot({ clip: { x: Math.round(width / 2), y: 1, width: 1, height: 1 } });
            const top = await page.evaluate(async (png) => {
                const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
                const canvas = new OffscreenCanvas(1, 1);
                const context = canvas.getContext("2d");
                context.drawImage(image, 0, 0);
                return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
            }, pixel.toString("base64"));
            const wanted = bar ? bar.match(/[\da-f]{2}/gi).map((part) => parseInt(part, 16)) : null;
            if (!wanted || wanted.some((value, i) => Math.abs(value - top[i]) > 12)) {
                problems.push(`${screen} ${dark ? "dark" : "light"} ${path}: title bar ${bar}, top of page #${hex(top)}`);
            }
            await tour.context.close();
        }
    }
    assert.deepEqual(problems, []);
});
