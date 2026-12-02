// Estúdio Web in a real browser: `npm run test:studio` in this folder.
// Sign-in is replaced by a stub that reads the student's id from localStorage ("test-uid").
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const AUTH_STUB = `export async function requireUser() { return { uid: localStorage.getItem("test-uid") ?? "ana" }; }`;
const BLUE = "rgb(47, 111, 228)"; // h1 color in the "site" template's css/style.css

function serve(root, overrides = {}) {
    return new Promise((resolve) => {
        const server = createServer((request, response) => {
            const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
            if (overrides[path]) return response.writeHead(200, { "content-type": "text/javascript" }).end(overrides[path]);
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
before(async () => {
    browser = await chromium.launch();
    site = await serve(ROOT, { "/js/auth.js": AUTH_STUB });
});
after(async () => {
    await browser?.close();
    site?.server.close();
});

async function openStudio(options = {}) {
    const context = await browser.newContext({ acceptDownloads: true, ...options });
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ body: "" }));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${site.url}/estudio.html`);
    return { context, page, errors };
}

async function createSite(page, name) {
    await page.locator("#new-project").click();
    await page.locator("#dialog input[type=text]").fill(name);
    await page.locator("#dialog-confirm").click();
    await page.locator("#workspace:not([hidden])").waitFor();
}

const tree = (page) => page.locator("#tree .tree-item span").allTextContents();
const CODEMIRROR = "/vendor/codemirror-6.44.2/codemirror.js";
const editorText = (page) => page.locator(".cm-editor").evaluate(async (element, url) =>
    (await import(url)).EditorView.findFromDOM(element).state.doc.toString(), CODEMIRROR);

async function openInTree(page, ...names) {
    for (const name of names) await page.locator("#tree .tree-item", { hasText: new RegExp(`^${name.replace(".", "\\.")}$`) }).click();
}

// Puts the cursor right after `marker` in the open file and types `text`.
async function typeAfter(page, marker, text) {
    await page.locator(".cm-editor").evaluate(async (element, [marker, url]) => {
        const view = (await import(url)).EditorView.findFromDOM(element);
        const at = view.state.doc.toString().indexOf(marker) + marker.length;
        view.dispatch({ selection: { anchor: at } });
        view.focus();
    }, [marker, CODEMIRROR]);
    await page.keyboard.insertText(text);
}

// Checks one page of the site in a frame: the shared stylesheet applied and the image loaded.
async function checkSobre(frame) {
    await frame.locator("h1", { hasText: "Sobre mim" }).waitFor();
    assert.equal(await frame.locator("h1").evaluate((element) => getComputedStyle(element).color), BLUE);
    await frame.locator("img").evaluate((image) => image.complete || new Promise((resolve) => image.addEventListener("load", resolve, { once: true })));
    assert.ok(await frame.locator("img").evaluate((image) => image.naturalWidth > 0), "the image in paginas/sobre.html loaded");
}

test("preview and the downloaded site agree on a page in a subfolder", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Meu Site");

    // The template's second page is paginas/sobre.html with ../css/style.css; give it an image too.
    await openInTree(page, "sobre.html");
    await typeAfter(page, "<h1>Sobre mim</h1>", '\n    <img src="../imagens/bit.webp" alt="O Bit">');

    // In the preview, start on the home page and follow its link.
    await page.locator("#page-select").selectOption("index.html");
    const preview = page.frameLocator("#preview");
    await preview.locator("a", { hasText: "Sobre mim" }).click();
    await checkSobre(preview);
    assert.equal(await page.locator("#page-select").inputValue(), "paginas/sobre.html");

    // Download, extract with a standard tool, and do the same on the real files.
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
    assert.equal(download.suggestedFilename(), "meu-site.zip");
    const dir = mkdtempSync(join(tmpdir(), "estudio-"));
    await download.saveAs(join(dir, "site.zip"));
    execFileSync("unzip", ["-q", join(dir, "site.zip"), "-d", dir]);
    for (const path of ["index.html", "css/style.css", "paginas/sobre.html", "imagens/bit.webp"]) {
        assert.ok(existsSync(join(dir, "meu-site", path)), `${path} is in the ZIP`);
    }
    const extracted = await serve(join(dir, "meu-site"));
    try {
        const live = await context.newPage();
        await live.goto(`${extracted.url}/index.html`);
        await live.locator("a", { hasText: "Sobre mim" }).click();
        await live.waitForURL(/paginas\/sobre\.html$/);
        await checkSobre(live);
    } finally {
        extracted.server.close();
    }

    assert.deepEqual(errors, []);
    await context.close();
});

test("saved work comes back after a reload, separately for each student", async () => {
    const { context, page, errors } = await openStudio();
    await page.evaluate(() => localStorage.setItem("test-uid", "ana"));
    await page.reload();
    await createSite(page, "Site da Ana");

    await openInTree(page, "index.html");
    await typeAfter(page, "<p>Bem-vindo ao meu site!</p>", "\n    <p>Feito pela Ana.</p>");
    await page.locator("#add-folder").click();
    await page.locator("#dialog input[type=text]").fill("vazia");
    await page.locator("#dialog-confirm").click();
    await page.locator("#save-state", { hasText: "Salvo neste aparelho" }).waitFor();

    await page.reload();
    await page.locator("#workspace:not([hidden])").waitFor();
    assert.ok((await tree(page)).includes("vazia"), "the empty folder came back");
    await openInTree(page, "index.html");
    assert.match(await editorText(page), /Feito pela Ana\./);

    // Another student on the same tablet sees only their own sites.
    await page.evaluate(() => localStorage.setItem("test-uid", "bia"));
    await page.goto(`${site.url}/estudio.html`);
    await page.locator("#projects:not([hidden])").waitFor();
    assert.equal(await page.locator("#project-list li").count(), 0);
    await page.evaluate(() => localStorage.setItem("test-uid", "ana"));
    await page.reload();
    assert.deepEqual(await page.locator("#project-list strong").allTextContents(), ["Site da Ana"]);

    assert.deepEqual(errors, []);
    await context.close();
});

test("on a tablet: typing HTML and accents, switching files and undoing", async () => {
    const { context, page, errors } = await openStudio({ ...devices["Galaxy Tab S4"] });
    await createSite(page, "Tablet");

    await page.locator(".pane-tabs [data-pane=files]").tap();
    await openInTree(page, "index.html");
    await page.locator(".pane-tabs [data-pane=code]").click();
    await typeAfter(page, "<p>Bem-vindo ao meu site!</p>", "\n    ");
    await page.keyboard.type("<p>");
    await page.keyboard.insertText("Olá, ação e coração");
    assert.match(await editorText(page), /<p>Olá, ação e coração<\/p>/, "the tag closed itself and accents stayed");

    // Switch to the stylesheet and back: the edit is still there.
    await page.locator(".pane-tabs [data-pane=files]").tap();
    await openInTree(page, "css", "style.css");
    assert.match(await editorText(page), /font-family/);
    await page.locator(".file-tab button", { hasText: "index.html" }).tap();
    assert.match(await editorText(page), /Olá, ação e coração/);

    // The on-screen undo button removes the last edit.
    const before = await editorText(page);
    await typeAfter(page, "coração", "!");
    assert.notEqual(await editorText(page), before);
    await page.locator(".symbols [title=Desfazer]").tap();
    assert.equal(await editorText(page), before);

    // The result pane shows the new text.
    await page.locator(".pane-tabs [data-pane=result]").tap();
    await page.frameLocator("#preview").locator("p", { hasText: "Olá, ação e coração" }).waitFor();

    assert.deepEqual(errors, []);
    await context.close();
});
