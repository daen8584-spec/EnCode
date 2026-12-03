// Estúdio Web's project model and ZIP writer, in Node: `npm run test:units` in this folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    MAX_PROJECT_BYTES, ProjectError, addFile, addFolder, addImage, addOwnImage, childrenOf, cleanName, foldersFor, freeName, fromTemplate,
    imageSource, moveTo, newProject, pagesOf,
    pythonFilesOf, remove, rename, resolve
} from "../js/studio-project.js";
import { deleteProject, listProjects, loadProject, saveProject } from "../js/studio-store.js";
import { zipProject } from "../js/studio-zip.js";

const memoryStorage = () => {
    const items = new Map();
    return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: (key) => items.delete(key) };
};

test("links resolve the way a server resolves them", () => {
    assert.deepEqual(resolve("paginas/sobre.html", "../css/style.css"), { path: "css/style.css", hash: "" });
    assert.deepEqual(resolve("paginas/sobre.html", "../index.html#topo"), { path: "index.html", hash: "#topo" });
    assert.deepEqual(resolve("index.html", "./paginas/sobre.html?x=1"), { path: "paginas/sobre.html", hash: "" });
    assert.deepEqual(resolve("paginas/sobre.html", "/imagens/bit.webp"), { path: "imagens/bit.webp", hash: "" });
    assert.equal(resolve("index.html", "../fora.html"), null, "cannot leave the project");
    assert.equal(resolve("index.html", "https://example.com"), null);
    assert.equal(resolve("index.html", "//example.com/a.css"), null);
    assert.equal(resolve("index.html", "mailto:a@b.c"), null);
});

test("names are cleaned and checked", () => {
    assert.equal(cleanName("  Sobre Mim.HTML "), "sobre-mim.html");
    assert.equal(cleanName("Ação & Coração.css"), "acao-coracao.css");
    const project = newProject("Teste");
    assert.throws(() => addFile(project, "", "notas.txt"), ProjectError);
    assert.throws(() => addFolder(project, "", "pasta.css"), ProjectError);
    addFile(project, "", "index.html");
    assert.throws(() => addFile(project, "", "index.html"), ProjectError, "no duplicates");
});

test("a Python project has main.py importing jogo.py, and only .py files run", () => {
    const project = fromTemplate("Jogo", "python");
    assert.deepEqual(Object.keys(pythonFilesOf(project)).sort(), ["jogo.py", "main.py"]);
    assert.match(project.entries["main.py"].text, /^import jogo$/m);
    assert.deepEqual(pagesOf(project), []);
    addFile(project, "", "notas.html", "<p>oi</p>");
    assert.deepEqual(Object.keys(pythonFilesOf(project)).sort(), ["jogo.py", "main.py"]);
    assert.throws(() => addFile(project, "", "script.js"), ProjectError);
});

test("folders keep their contents through renames and removal, and empty folders are kept", () => {
    const project = newProject("Teste");
    addFolder(project, "", "vazia");
    addFile(project, "paginas", "sobre.html", "<h1>Oi</h1>");
    assert.deepEqual(childrenOf(project), ["paginas", "vazia"]);
    assert.equal(rename(project, "paginas", "secoes"), "secoes");
    assert.equal(project.entries["secoes/sobre.html"].text, "<h1>Oi</h1>");
    assert.equal(project.entries["paginas/sobre.html"], undefined);
    remove(project, "secoes");
    assert.deepEqual(Object.keys(project.entries), ["vazia"]);
});

test("files and folders move between folders, never into themselves", () => {
    const project = newProject("Teste");
    addFolder(project, "", "css");
    addFile(project, "", "style.css", "h1 { color: red; }");
    assert.equal(moveTo(project, "style.css", "css"), "css/style.css");
    assert.equal(project.entries["css/style.css"].text, "h1 { color: red; }");
    assert.equal(project.entries["style.css"], undefined);

    addFile(project, "", "style.css");
    assert.throws(() => moveTo(project, "style.css", "css"), ProjectError, "a file with that name is already there");
    assert.equal(moveTo(project, "style.css", "css", "extra.css"), "css/extra.css", "move and rename at once");

    addFolder(project, "css", "temas");
    assert.deepEqual(foldersFor(project, "css"), [""], "css cannot go into itself or css/temas");
    assert.throws(() => moveTo(project, "css", "css/temas"), ProjectError);
    addFolder(project, "", "estilos");
    assert.equal(moveTo(project, "css", "estilos"), "estilos/css");
    assert.ok(project.entries["estilos/css/temas"] && project.entries["estilos/css/style.css"]);
});

test("images keep their own extension", () => {
    const project = newProject("Teste");
    assert.equal(addImage(project, "imagens", "raposa.png", "assets/mascot.webp"), "imagens/raposa.webp");
    assert.equal(rename(project, "imagens/raposa.webp", "bit"), "imagens/bit.webp");
});

test("the two-page template links a page in a subfolder to shared CSS", () => {
    const project = fromTemplate("Meu Site", "site");
    assert.deepEqual(pagesOf(project), ["index.html", "paginas/sobre.html"]);
    assert.match(project.entries["paginas/sobre.html"].text, /href="\.\.\/css\/style\.css"/);
    assert.equal(project.entries["imagens/bit.webp"].asset, "assets/mascot.webp");
    assert.ok(existsSync(new URL(`../${project.entries["imagens/bit.webp"].asset}`, import.meta.url)), "the template's image exists");
});

test("projects are saved per student", () => {
    const storage = memoryStorage();
    const ana = fromTemplate("Site da Ana", "blank");
    saveProject(storage, "ana", ana);
    saveProject(storage, "bia", fromTemplate("Site da Bia", "blank"));
    assert.deepEqual(listProjects(storage, "ana").map((item) => item.name), ["Site da Ana"]);
    assert.deepEqual(loadProject(storage, "ana", ana.id).entries, ana.entries);
    assert.equal(loadProject(storage, "bia", ana.id), null);
    deleteProject(storage, "ana", ana.id);
    assert.deepEqual(listProjects(storage, "ana"), []);
    assert.equal(listProjects(storage, "bia").length, 1);
});

test("the ZIP opens with a standard tool, folders and accents included", async () => {
    const project = fromTemplate("Meu Site", "site");
    addFolder(project, "", "vazia");
    addFile(project, "paginas", "acao.html", "<p>Ação e coração</p>");
    const bytes = await zipProject(project, "meu-site", async (asset) => readFileSync(new URL(`../${asset}`, import.meta.url)));
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    writeFileSync(join(dir, "site.zip"), bytes);
    execFileSync("unzip", ["-tq", join(dir, "site.zip")]);
    execFileSync("unzip", ["-q", join(dir, "site.zip"), "-d", dir]);
    assert.ok(statSync(join(dir, "meu-site/vazia")).isDirectory());
    assert.equal(readFileSync(join(dir, "meu-site/paginas/acao.html"), "utf8"), "<p>Ação e coração</p>");
    assert.deepEqual(readFileSync(join(dir, "meu-site/imagens/bit.webp")), readFileSync(new URL("../assets/mascot.webp", import.meta.url)));
});


// A 1x1 red PNG, as a page would hand it over after reading a file from the device.
const RED_DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

test("images from the device are kept in the project and go into the ZIP", async () => {
    const project = fromTemplate("Meu Site", "site");
    assert.equal(addOwnImage(project, "imagens", "ponto.jpg", RED_DOT), "imagens/ponto.png", "the name follows the picture's real type");
    assert.equal(freeName(project, "imagens", "ponto.png"), "ponto-2.png");
    assert.equal(addOwnImage(project, "imagens", freeName(project, "imagens", "ponto.png"), RED_DOT), "imagens/ponto-2.png");
    assert.equal(imageSource(project.entries["imagens/ponto.png"], "https://site"), RED_DOT);
    assert.equal(imageSource(project.entries["imagens/bit.webp"], "https://site"), "https://site/assets/mascot.webp");
    assert.throws(() => addOwnImage(project, "", "x.png", "data:text/html;base64,PHNjcmlwdD4="), ProjectError);
    assert.throws(() => addOwnImage(project, "", "x.svg", "data:image/svg+xml;base64,PHN2Zz4="), ProjectError);

    const bytes = await zipProject(project, "meu-site", async (asset) => readFileSync(new URL(`../${asset}`, import.meta.url)));
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    writeFileSync(join(dir, "site.zip"), bytes);
    execFileSync("unzip", ["-q", join(dir, "site.zip"), "-d", dir]);
    assert.deepEqual(readFileSync(join(dir, "meu-site/imagens/ponto.png")), Buffer.from(RED_DOT.split(",")[1], "base64"));
});

test("nothing is added when it would make the project too big", () => {
    const project = fromTemplate("Meu Site", "blank");
    const before = JSON.stringify(project.entries);
    const big = `data:image/png;base64,${"A".repeat(MAX_PROJECT_BYTES)}`;
    assert.throws(() => addOwnImage(project, "", "grande.png", big), ProjectError);
    assert.throws(() => addFile(project, "", "grande.css", "a".repeat(MAX_PROJECT_BYTES)), ProjectError);
    assert.equal(JSON.stringify(project.entries), before, "a refused file leaves no trace");
});
