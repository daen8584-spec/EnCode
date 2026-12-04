// Estúdio Web in a real browser: `npm run test:studio` in this folder.
// Sign-in is replaced by a stub that reads the student's id from localStorage ("test-uid").
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, devices } from "playwright";
import { ENFORCE, serveSite, takeReports, unexpectedReports } from "./site-server.mjs";

const AUTH_STUB = `export async function requireUser() { return { uid: localStorage.getItem("test-uid") ?? "ana" }; }`;
// No account in these tests: every call to Firestore fails as if offline, so work stays on the device.
// tests/studio-sync-browser.test.mjs covers the account, on the emulator.
const OFFLINE = "() => Promise.reject(new Error('offline in this test'))";
const FIREBASE_STUB = `export const db = null;
export const collection = () => null, doc = () => null, serverTimestamp = () => null, increment = () => null;
export const getDocs = ${OFFLINE}, runTransaction = ${OFFLINE}, setDoc = ${OFFLINE};`;
const BLUE = "rgb(47, 111, 228)"; // h1 color in the "site" template's css/style.css
const RED = "rgb(255, 0, 0)";      // h1 color in the print-only stylesheet the first test adds

let browser;
let site;
before(async () => {
    browser = await chromium.launch();
    site = await serveSite({ overrides: { "/js/auth.js": AUTH_STUB, "/js/firebase.js": FIREBASE_STUB } });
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

async function createSite(page, name, template = "site") {
    await page.locator("#new-project").click();
    await page.locator("#dialog input[type=text]").fill(name);
    await page.locator(`#dialog input[name=template][value=${template}]`).check();
    await page.locator("#dialog-confirm").click();
    await page.locator("#workspace:not([hidden])").waitFor();
}

const tree = (page) => page.locator("#tree .tree-item span").allTextContents();
const CODEMIRROR = "/js/codemirror.js"; // written by tools/codemirror, points at the current bundle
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

// Checks one page of the site in a frame: the shared stylesheet applied, the print-only one only
// when printing, and the image loaded.
async function checkSobre(frame, page) {
    await frame.locator("h1", { hasText: "Sobre mim" }).waitFor();
    const color = () => frame.locator("h1").evaluate((element) => getComputedStyle(element).color);
    assert.equal(await color(), BLUE);
    await page.emulateMedia({ media: "print" });
    assert.equal(await color(), RED);
    await page.emulateMedia({ media: "screen" });
    await frame.locator("img").evaluate((image) => image.complete || new Promise((resolve) => image.addEventListener("load", resolve, { once: true })));
    assert.ok(await frame.locator("img").evaluate((image) => image.naturalWidth > 0), "the image in paginas/sobre.html loaded");
}

test("preview and the downloaded site agree on a page in a subfolder", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Meu Site");

    // A print-only stylesheet, which must not change the page on screen.
    await openInTree(page, "css");
    await page.locator("#add-file").click();
    await page.locator("#dialog input[type=text]").fill("print.css");
    await page.locator("#dialog-confirm").click();
    await page.keyboard.insertText("h1 { color: red; }");

    // The template's second page is paginas/sobre.html with ../css/style.css; give it an image
    // and the print stylesheet too.
    await openInTree(page, "sobre.html");
    await typeAfter(page, "<h1>Sobre mim</h1>", '\n    <img src="../imagens/bit.webp" alt="O Bit">');
    await typeAfter(page, '<link rel="stylesheet" href="../css/style.css">', '\n    <link rel="stylesheet" href="../css/print.css" media="print">');

    // In the preview, start on the home page and follow its link.
    await page.locator("#page-select").selectOption("index.html");
    const preview = page.frameLocator("#preview");
    await preview.locator("a", { hasText: "Sobre mim" }).click();
    await checkSobre(preview, page);
    assert.equal(await page.locator("#page-select").inputValue(), "paginas/sobre.html");

    // Download, extract with a standard tool, and do the same on the real files.
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
    assert.equal(download.suggestedFilename(), "meu-site.zip");
    const dir = mkdtempSync(join(tmpdir(), "estudio-"));
    await download.saveAs(join(dir, "site.zip"));
    execFileSync("unzip", ["-q", join(dir, "site.zip"), "-d", dir]);
    for (const path of ["index.html", "css/style.css", "css/print.css", "paginas/sobre.html", "imagens/bit.webp"]) {
        assert.ok(existsSync(join(dir, "meu-site", path)), `${path} is in the ZIP`);
    }
    // Opened straight from the folder, as Bit tells the student to do, and from a web server.
    const live = await context.newPage();
    await live.goto(pathToFileURL(join(dir, "meu-site", "index.html")).href);
    await live.locator("a", { hasText: "Sobre mim" }).click();
    await live.waitForURL(/paginas\/sobre\.html$/);
    await checkSobre(live, live);
    const extracted = await serveSite({ root: join(dir, "meu-site") });
    try {
        await live.goto(`${extracted.url}/index.html`);
        await live.locator("a", { hasText: "Sobre mim" }).click();
        await live.waitForURL(/paginas\/sobre\.html$/);
        await checkSobre(live, live);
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

test("a save the device refuses keeps the student on the site, with retry and download", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Sem Espaco");
    await page.locator("#save-state", { hasText: "Salvo neste aparelho" }).waitFor();

    // The device is full from now on.
    await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith("encoder-studio:") && window.storageFull) throw new DOMException("full", "QuotaExceededError");
            return original.call(this, key, value);
        };
        window.storageFull = true;
    });
    await openInTree(page, "index.html");
    await typeAfter(page, "<p>Bem-vindo ao meu site!</p>", "\n    <p>Mudança importante</p>");
    await page.locator("#save-problem:not([hidden])").waitFor();

    // Going back does not leave the site or lose the change.
    await page.locator("#back").click();
    assert.ok(await page.locator("#workspace").isVisible(), "still in the editor");
    assert.match(await editorText(page), /Mudança importante/);

    // The download from the warning has the latest text.
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#save-download").click()]);
    const dir = mkdtempSync(join(tmpdir(), "estudio-"));
    await download.saveAs(join(dir, "site.zip"));
    execFileSync("unzip", ["-q", join(dir, "site.zip"), "-d", dir]);
    assert.match(readFileSync(join(dir, "sem-espaco", "index.html"), "utf8"), /Mudança importante/);

    // Once there is room again, retrying saves and the student can leave.
    await page.evaluate(() => { window.storageFull = false; });
    await page.locator("#save-retry").click();
    await page.locator("#save-problem").waitFor({ state: "hidden" });
    await page.locator("#back").click();
    await page.locator("#projects:not([hidden])").waitFor();
    await page.locator(".project-open", { hasText: "Sem Espaco" }).click();
    await openInTree(page, "index.html");
    assert.match(await editorText(page), /Mudança importante/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("a file moves into a folder from its menu", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Mudanca");
    await page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();
    await page.locator("#add-file").click();
    await page.locator("#dialog input[type=text]").fill("extra.css");
    await page.locator("#dialog-confirm").click();
    await page.keyboard.insertText("p { color: green; }");

    await page.locator("#tree .tree-row", { hasText: /^extra\.css/ }).locator(".tree-more").click();
    await page.locator("#dialog select").selectOption("css");
    await page.locator("#dialog-confirm").click();

    const moved = page.locator("#tree .tree-item", { hasText: /^extra\.css$/ });
    assert.match(await moved.getAttribute("style"), /--depth:\s*1/, "extra.css is one level down, inside css/");
    assert.equal(await page.locator(".file-tab.is-active button").first().getAttribute("title"), "css/extra.css");
    assert.match(await editorText(page), /color: green/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("a folder renamed to \"delete\" is renamed, not deleted", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Nomes");
    await page.locator("#tree .tree-row", { hasText: /^imagens/ }).locator(".tree-more").click();
    await page.locator("#dialog input[type=text]").fill("delete");
    await page.locator("#dialog-confirm").click();

    await page.locator("#dialog").waitFor({ state: "hidden" });
    assert.ok((await tree(page)).includes("delete"), "the folder has its new name");
    await page.locator("#save-state", { hasText: "Salvo neste aparelho" }).waitFor();

    await page.reload();
    await page.locator("#workspace:not([hidden])").waitFor();
    const names = await tree(page);
    assert.ok(names.includes("delete") && names.includes("bit.webp"), "the folder and the image inside it are still there");
    assert.ok(!names.includes("imagens"));

    assert.deepEqual(errors, []);
    await context.close();
});

// ---------- Python ----------

const consoleText = (page) => page.locator("#console").innerText();

async function runAndAnswer(page, answer) {
    await page.locator("#run").click();
    const field = page.locator("#console .console-input");
    await field.waitFor();
    await field.fill(answer);
    await field.press("Enter");
    await page.locator("#run:not([disabled])").waitFor();
}

test("a Python project imports its own file, runs again after an edit, and runs the same with Python 3", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Meu Jogo", "python");

    // A Python-only project opens on main.py with the console ready.
    assert.equal(await page.locator(".file-tab.is-active button").first().getAttribute("title"), "main.py");
    assert.equal(await page.locator("#run-label").textContent(), "Executar main.py");
    assert.ok(await page.locator("#console").isVisible());

    await runAndAnswer(page, "Ana");
    assert.match(await consoleText(page), /Qual é o seu nome\? Ana\nOlá, Ana! Bem-vindo ao jogo\./);

    // Edit the imported file: the button now runs jogo.py, so go back to main.py and run again.
    await openInTree(page, "jogo.py");
    assert.equal(await page.locator("#run-label").textContent(), "Executar jogo.py");
    await typeAfter(page, "Bem-vindo ao jogo.", " Boa sorte!");
    await openInTree(page, "main.py");
    await runAndAnswer(page, "Ana");
    assert.match(await consoleText(page), /Olá, Ana! Bem-vindo ao jogo\. Boa sorte!/);

    // Opening an HTML or CSS file would bring the page back; this project has none, so the console stays.
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
    const dir = mkdtempSync(join(tmpdir(), "estudio-"));
    await download.saveAs(join(dir, "jogo.zip"));
    execFileSync("unzip", ["-q", join(dir, "jogo.zip"), "-d", dir]);
    const printed = execFileSync("python3", ["main.py"], { cwd: join(dir, "meu-jogo"), input: "Ana\n", encoding: "utf8" });
    assert.match(printed, /Olá, Ana! Bem-vindo ao jogo\. Boa sorte!/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("Python runs the text exactly as written, stops when asked, and recovers after an infinite loop", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Testes", "python");
    const setMain = (code) => page.locator(".cm-editor").evaluate(async (element, [code, url]) => {
        const view = (await import(url)).EditorView.findFromDOM(element);
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } });
    }, [code, CODEMIRROR]);

    // Accents and an arrow inside a string print as written, as they would with Python 3.
    await setMain('print("Ação → coração ≥ 3")\n');
    await page.locator("#run").click();
    await page.locator("#run:not([disabled])").waitFor();
    assert.equal((await consoleText(page)).trim(), "Ação → coração ≥ 3");

    // A run waiting for input can be stopped, and nothing else runs meanwhile.
    await setMain('nome = input("Nome? ")\nprint("Oi", nome)\n');
    await page.locator("#run").click();
    await page.locator("#console .console-input").waitFor();
    assert.ok(await page.locator("#run").isDisabled(), "no second run while one waits for input");
    await page.locator("#stop").click();
    await page.locator("#console", { hasText: "Execução parada." }).waitFor();
    assert.ok(!(await consoleText(page)).includes("Oi"));

    // An infinite loop hits the time limit, and the next run works.
    await setMain("while True:\n    pass\n");
    await page.locator("#run").click();
    await page.locator("#console", { hasText: "laço infinito" }).waitFor({ timeout: 15000 });
    await setMain('print("de volta")\n');
    await page.locator("#run").click();
    await page.locator("#run:not([disabled])").waitFor();
    assert.equal((await consoleText(page)).trim(), "de volta");

    assert.deepEqual(errors, []);
    await context.close();
});

test("in a site with HTML and Python, the result follows the open file", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Misto");
    await page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();
    await page.locator("#add-file").click();
    await page.locator("#dialog input[type=text]").fill("contas.py");
    await page.locator("#dialog-confirm").click();
    assert.ok(await page.locator("#console").isVisible() && !(await page.locator("#preview").isVisible()));
    await page.locator("#run").click();
    await page.locator("#console", { hasText: "Olá!" }).waitFor();

    await openInTree(page, "style.css");
    assert.ok(await page.locator("#preview").isVisible() && !(await page.locator("#console").isVisible()));
    assert.equal(await page.locator("#page-select").inputValue(), "index.html");

    assert.deepEqual(errors, []);
    await context.close();
});

// ---------- Bit ----------

// Replaces the first `from` in the open file with `to`, as one edit.
const replaceInEditor = (page, from, to) => page.locator(".cm-editor").evaluate(async (element, [from, to, url]) => {
    const view = (await import(url)).EditorView.findFromDOM(element);
    const at = view.state.doc.toString().indexOf(from);
    view.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
}, [from, to, CODEMIRROR]);

async function openBit(page) {
    if (await page.locator("#bit-panel").isHidden()) await page.locator("#bit-open").click();
    await page.locator("#bit-panel:not([hidden])").waitFor();
}

async function askBit(page, question) {
    await openBit(page);
    await page.locator("#bit-question").fill(question);
    await page.locator("#bit-ask button").click();
}

// Waits until the preview's heading is (or is not) the given color; the preview refreshes shortly after an edit.
async function expectH1Color(page, color, { not = false } = {}) {
    const deadline = Date.now() + 5000;
    let seen;
    while (Date.now() < deadline) {
        seen = await page.frameLocator("#preview").locator("h1").evaluate((element) => getComputedStyle(element).color).catch(() => null);
        if (seen && (seen === color) !== not) return;
        await page.waitForTimeout(100);
    }
    assert.fail(`heading color ${seen} ${not ? "is still" : "is not"} ${color}`);
}

test("Bit finds a broken stylesheet link, explains it, fixes it with one tap, and undo puts it back", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Bit Ajuda");
    await openInTree(page, "sobre.html");
    await replaceInEditor(page, 'href="../css/style.css"', 'href="style.css"');
    await page.frameLocator("#preview").locator("h1", { hasText: "Sobre mim" }).waitFor();
    await expectH1Color(page, BLUE, { not: true }); // without its stylesheet the heading is not blue

    await page.locator("#bit-count-bar", { hasText: "1" }).waitFor();
    await openBit(page);
    const finding = page.locator("#bit-findings .finding", { hasText: "style.css" });
    assert.equal(await finding.locator(".finding-where").textContent(), "paginas/sobre.html · linha 6");
    assert.match(await finding.textContent(), /Ele está em css\/style\.css/);

    await finding.getByRole("button", { name: "Corrigir caminho" }).click();
    assert.match(await editorText(page), /href="\.\.\/css\/style\.css"/);
    await expectH1Color(page, BLUE);
    await page.locator("#bit-count-bar").waitFor({ state: "hidden" });

    // One undo restores exactly what the student had.
    await page.locator(".symbols [title=Desfazer]").click();
    assert.match(await editorText(page), /href="style\.css"/);
    assert.doesNotMatch(await editorText(page), /\.\.\/css\/style\.css/);
    await expectH1Color(page, BLUE, { not: true });

    assert.deepEqual(errors, []);
    await context.close();
});

test("with two stylesheets of the same name, Bit lets the student choose", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Dois Estilos");
    await page.locator("#add-folder").click();
    await page.locator("#dialog input[type=text]").fill("temas");
    await page.locator("#dialog-confirm").click();
    await page.locator("#add-file").click();
    await page.locator("#dialog input[type=text]").fill("style.css");
    await page.locator("#dialog-confirm").click();
    await openInTree(page, "sobre.html");
    await replaceInEditor(page, 'href="../css/style.css"', 'href="style.css"');

    await openBit(page);
    const finding = page.locator("#bit-findings .finding", { hasText: "Qual deles" });
    await finding.waitFor();
    assert.deepEqual(await finding.locator(".finding-fixes button").allTextContents(), ["Usar css/style.css", "Usar temas/style.css"]);
    await finding.getByRole("button", { name: "Usar temas/style.css" }).click();
    assert.match(await editorText(page), /href="\.\.\/temas\/style\.css"/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("a Python error in an imported file opens that file at the line, and goes stale after an edit", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Erro", "python");
    await openInTree(page, "jogo.py");
    await replaceInEditor(page, 'return "Olá, "', 'return 1 / 0 + "Olá, "');
    await openInTree(page, "main.py");
    await runAndAnswer(page, "Ana");
    await page.locator("#console .console-goto", { hasText: "Ver jogo.py, linha 2" }).waitFor();

    await openBit(page);
    const finding = page.locator("#bit-findings .finding.is-python");
    assert.equal(await finding.locator(".finding-where").textContent(), "jogo.py · linha 2");
    await finding.locator(".finding-where").click();
    assert.equal(await page.locator(".file-tab.is-active button").first().getAttribute("title"), "jogo.py");
    const cursorLine = await page.locator(".cm-editor").evaluate(async (element, url) => {
        const view = (await import(url)).EditorView.findFromDOM(element);
        return view.state.doc.lineAt(view.state.selection.main.head).number;
    }, CODEMIRROR);
    assert.equal(cursorLine, 2);

    // After an edit, Bit no longer says the error is there for sure.
    await replaceInEditor(page, "1 / 0 + ", "");
    await openBit(page);
    await page.locator("#bit-findings .finding.is-python.is-stale").waitFor();
    assert.match(await page.locator("#bit-findings .finding.is-python").textContent(), /Execute de novo para conferir/);
    await page.locator("#bit-count").waitFor({ state: "hidden" });

    assert.deepEqual(errors, []);
    await context.close();
});

test("Bit answers a direct question first, leads with the stylesheet for a page without color, and says when it finds nothing", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Perguntas");
    await openInTree(page, "index.html");
    await replaceInEditor(page, 'src="imagens/bit.webp"', 'src="bit.webp"');

    await askBit(page, "O que é margin?");
    await page.locator("#bit-answer h4", { hasText: "margin" }).waitFor();
    assert.match(await page.locator("#bit-answer .bit-lesson").textContent(), /Espaçamento/);

    await replaceInEditor(page, 'href="css/style.css"', 'href="estilo.css"');
    await askBit(page, "Por que minha página está sem cor?");
    const first = page.locator("#bit-answer .finding").first();
    await first.waitFor();
    assert.match(await first.textContent(), /arquivo de estilo "estilo\.css"/);
    assert.equal(await page.locator("#bit-answer .finding", { hasText: "imagem" }).count(), 0, "the broken image is listed below, not as the answer");
    assert.equal(await page.locator("#bit-findings .finding", { hasText: "imagem" }).count(), 1);

    await replaceInEditor(page, 'href="estilo.css"', 'href="css/style.css"');
    await askBit(page, "Por que minha página está sem cor?");
    await page.locator("#bit-answer", { hasText: "Não encontrei nada no seu projeto que explique isso." }).waitFor();
    assert.match(await page.locator("#bit-answer .bit-lesson").textContent(), /Cor do texto/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("Bit uses the browser's own CSS check and offers the fix", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Css");
    await openInTree(page, "style.css");
    await replaceInEditor(page, "color: #2f6fe4;", "colr: #2f6fe4;");
    await openBit(page);
    const finding = page.locator("#bit-findings .finding", { hasText: 'propriedade "colr"' });
    await finding.waitFor();
    await finding.getByRole("button", { name: "Trocar por color" }).click();
    assert.match(await editorText(page), /h1 \{\n    color: #2f6fe4;/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("on a tablet, Bit opens from the top bar and a finding takes the student to the code", async () => {
    const { context, page, errors } = await openStudio({ ...devices["Galaxy Tab S4"] });
    await createSite(page, "Tablet Bit");
    await replaceInEditor(page, 'href="css/style.css"', 'href="style.css"');
    await page.locator("#bit-count-bar", { hasText: "1" }).waitFor();
    await page.locator("#bit-open").tap();
    await page.locator("#bit-findings .finding-where").tap();
    await page.locator("#bit-panel").waitFor({ state: "hidden" });
    assert.ok(await page.locator(".cm-editor").isVisible(), "the code is on screen");

    await page.locator("#bit-open").tap();
    await page.getByRole("button", { name: "Corrigir caminho" }).tap();
    assert.match(await editorText(page), /href="css\/style\.css"/);

    assert.deepEqual(errors, []);
    await context.close();
});

test("Ligar uses the page as it is when tapped, and does nothing once the page already has its stylesheet", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Ligar");
    await page.locator("#tree .tree-item", { hasText: /^index\.html$/ }).click();
    await page.locator("#add-file").click();
    await page.locator("#dialog input[type=text]").fill("extra.html");
    await page.locator("#dialog-confirm").click();
    await openBit(page);
    const offer = page.locator("#bit-findings .finding", { hasText: "Quer ligar css/style.css" });
    await offer.waitFor();

    // The page changes while the offer is on screen.
    await replaceInEditor(page, "<title>", '<meta name="description" content="Extra">\n    <title>');
    await offer.getByRole("button", { name: "Ligar" }).click();
    const text = await editorText(page);
    assert.match(text, /<meta name="description" content="Extra">\n    <title>extra<\/title>\n    <link rel="stylesheet" href="css\/style\.css">\n<\/head>/);

    // Undo, add the link by hand, then tap an old Ligar button: nothing is added twice.
    await page.locator(".symbols [title=Desfazer]").click();
    await openBit(page);
    const again = page.locator("#bit-findings .finding", { hasText: "Quer ligar css/style.css" });
    await again.waitFor();
    await replaceInEditor(page, "</head>", '    <link rel="stylesheet" href="css/style.css">\n</head>');
    await again.getByRole("button", { name: "Ligar" }).click();
    assert.equal((await editorText(page)).match(/<link rel="stylesheet"/g).length, 1);
    await page.locator(".toast", { hasText: "já foi resolvido" }).waitFor();

    assert.deepEqual(errors, []);
    await context.close();
});

test("Bit counts only the kind of question and answer, and asks whether it helped", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Contagem");
    await askBit(page, "O que é margin? Meu nome é Ana e estudo na Escola Azul");
    await page.locator("#bit-answer h4", { hasText: "margin" }).waitFor();
    await page.getByRole("button", { name: "Não ajudou" }).click();
    await page.locator(".bit-feedback", { hasText: "Obrigado" }).waitFor();
    await askBit(page, "qual é a capital da França?");
    await page.locator("#bit-answer", { hasText: "Ainda não sei responder" }).waitFor();

    const stored = await page.evaluate(() => localStorage.getItem("encoder-bit-stats"));
    const week = Object.keys(JSON.parse(stored))[0];
    assert.deepEqual(JSON.parse(stored)[week], {
        topic_css: 1, source_vocabulary: 1, notHelped_css: 1, notHelpedSource_vocabulary: 1,
        topic_unknown: 1, source_fallback: 1, fallback_unknown: 1
    });
    assert.doesNotMatch(stored, /Ana|Escola|margin|capital|França/, "nothing the student typed is kept");

    assert.deepEqual(errors, []);
    await context.close();
});

test("files from the device come into the project: code as files, a big photo made small enough to keep", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Fotos");
    // A noisy 2400x1600 photo (far over the project's room), a small PNG, a stylesheet and a file the
    // Estúdio does not take, handed to the picker the way the device would.
    await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 2400, height: 1600 });
        const context = canvas.getContext("2d");
        const noise = context.createImageData(2400, 1600);
        for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
        context.putImageData(noise, 0, 0);
        const photo = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.95));
        const dot = new Blob([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0))], { type: "image/png" });
        const files = new DataTransfer();
        files.items.add(new File([photo], "Minha Foto.JPG", { type: "image/jpeg" }));
        files.items.add(new File([dot], "ponto.png", { type: "image/png" }));
        files.items.add(new File(["h1 { color: red; }"], "extra.css", { type: "text/css" }));
        files.items.add(new File(["oi"], "notas.txt", { type: "text/plain" }));
        const input = document.querySelector("#import-input");
        input.files = files.files;
        input.dispatchEvent(new Event("change"));
    });
    await page.locator(".toast", { hasText: "notas.txt" }).waitFor();
    const names = await tree(page);
    for (const name of ["minha-foto.jpg", "ponto.png", "extra.css"]) assert.ok(names.includes(name), `${name} is in the project`);
    assert.ok(!names.includes("notas.txt"));

    // Saved within the project's room, and shown on a page.
    await page.waitForFunction(() => document.querySelector("#save-state").dataset.state !== "saving");
    const saved = await page.evaluate(async () => {
        const { loadProject } = await import("/js/studio-store.js");
        const { sizeOf } = await import("/js/studio-project.js");
        const project = loadProject(localStorage, "ana", location.hash.slice(1));
        return { size: sizeOf(project), photo: project.entries["minha-foto.jpg"].data.slice(0, 23) };
    });
    assert.equal(saved.photo, "data:image/jpeg;base64,");
    assert.ok(saved.size <= 200_000, `the project stays within its room (${saved.size} bytes)`);
    assert.equal(await page.locator("#space-text").textContent(), `${Math.round(saved.size / 1000)} de 200 KB usados`, "Arquivos shows the room used");

    await openInTree(page, "index.html");
    await typeAfter(page, "<h1>Fotos</h1>", '<img src="minha-foto.jpg" alt="Foto">');
    const image = page.frameLocator("#preview").locator('img[alt="Foto"]');
    await image.waitFor();
    assert.ok(await image.evaluate((element) => element.complete ? element.naturalWidth > 0 : new Promise((done) => { element.onload = () => done(element.naturalWidth > 0); })), "the photo shows in the preview");
    assert.deepEqual(errors, []);
    await context.close();
});

// Waits until `check` returns true, for things the page does a moment after it changes.
async function until(check, timeout = 3000) {
    const deadline = Date.now() + timeout;
    while (!(await check())) {
        if (Date.now() > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return true;
}

test("a link to a #part of another page opens that page scrolled to it", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Com Partes");
    await openInTree(page, "sobre.html");
    await typeAfter(page, "<p>Escreva aqui sobre você.</p>", '\n    <div style="height: 3000px"></div>\n    <h2 id="contato">Contato</h2>');
    await openInTree(page, "index.html");
    await typeAfter(page, "<p>Bem-vindo ao meu site!</p>", '\n    <a href="paginas/sobre.html#contato">Fale comigo</a>');

    await page.locator("#page-select").selectOption("index.html");
    const preview = page.frameLocator("#preview");
    await preview.locator("a", { hasText: "Fale comigo" }).click();
    await preview.locator("#contato").waitFor();
    assert.equal(await page.locator("#page-select").inputValue(), "paginas/sobre.html");
    const inView = () => preview.locator("#contato").evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
    });
    assert.ok(await until(inView), "#contato is scrolled into view");

    assert.deepEqual(errors, []);
    await context.close();
});

// The preview inherits estudio.html's Content-Security-Policy. A <base> breaks only that policy (base-uri),
// not the preview's own, so its report shows the tests see violations inside the preview frame.
test("estudio.html's Content-Security-Policy reaches the preview: a student's <base> is reported, and ignored when enforced", async () => {
    const { context, page, errors } = await openStudio();
    await createSite(page, "Com Base");
    await openInTree(page, "index.html");
    await typeAfter(page, '<link rel="stylesheet" href="css/style.css">', '\n    <base href="https://exemplo.com/">');
    await typeAfter(page, "<p>Bem-vindo ao meu site!</p>", '\n    <a id="sonda" href="destino.html">Sonda</a>');
    await page.locator("#page-select").selectOption("index.html");
    const probe = page.frameLocator("#preview").locator("#sonda");
    await probe.waitFor();

    const reports = await takeReports(site, (report) => /base-uri/.test(report["effective-directive"] ?? report["violated-directive"])
        && report["blocked-uri"].startsWith("https://exemplo.com"));
    assert.ok(reports.length > 0, "the base-uri violation was reported");
    assert.ok(reports.every((report) => report.disposition === (ENFORCE ? "enforce" : "report")));
    const href = await probe.evaluate((link) => link.href);
    if (ENFORCE) assert.ok(!href.startsWith("https://exemplo.com"), `the <base> was ignored, so the link stays on the site (${href})`);
    else assert.equal(href, "https://exemplo.com/destino.html", "report-only: the <base> still applies");

    assert.deepEqual(errors, []);
    await context.close();
});

test("nothing else in these tests broke the Content-Security-Policy", async () => {
    assert.deepEqual(await unexpectedReports(site), []);
});
