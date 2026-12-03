// Bit's checks and answers, in Node: `npm run test:units` in this folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addFile, addFolder, fromTemplate, newProject } from "../js/studio-project.js";
import { brokenLinks, references, relativePath, unstyledPages } from "../js/studio-links.js";
import { checkProject } from "../js/studio-checks.js";
import { answer, classify } from "../js/studio-bit.js";

// A small stand-in for CSS.supports: these pairs are recognized, and every listed property accepts "inherit".
const KNOWN = { color: ["red", "blue"], "font-size": ["20px"], margin: ["10px"], background: ["white"] };
const supports = (property, value) => value === "inherit" ? property in KNOWN : (KNOWN[property] ?? []).includes(value);

const site = () => fromTemplate("Site", "site");
const breakLink = (project, path, from, to) => { project.entries[path].text = project.entries[path].text.replace(from, to); };

test("paths are written relative to the file that has the link", () => {
    assert.equal(relativePath("paginas/sobre.html", "css/style.css"), "../css/style.css");
    assert.equal(relativePath("index.html", "css/style.css"), "css/style.css");
    assert.equal(relativePath("a/b/c.html", "a/x.css"), "../x.css");
    assert.equal(relativePath("a/b.html", "a/c.html"), "c.html");
});

test("each link is found with its exact place in the text", () => {
    const project = site();
    const ref = references(project).find((item) => item.file === "paginas/sobre.html" && item.tag === "link");
    assert.equal(project.entries[ref.file].text.slice(ref.from, ref.to), "../css/style.css");
    assert.equal(ref.line, 6);
});

test("a broken stylesheet link gets one fix when the file is unambiguous", () => {
    const project = site();
    breakLink(project, "paginas/sobre.html", "../css/style.css", "style.css");
    const [finding] = brokenLinks(project);
    assert.equal(finding.file, "paginas/sobre.html");
    assert.equal(finding.line, 6);
    assert.equal(finding.topic, "style");
    assert.match(finding.text, /Ele está em css\/style\.css/);
    assert.deepEqual(finding.fixes.map((fix) => [fix.label, fix.insert]), [["Corrigir caminho", "../css/style.css"]]);
});

test("with two files of that name, the student chooses", () => {
    const project = site();
    addFolder(project, "", "temas");
    addFile(project, "temas", "style.css", "h1 { color: red; }");
    breakLink(project, "paginas/sobre.html", "../css/style.css", "style.css");
    const [finding] = brokenLinks(project);
    assert.deepEqual(finding.fixes.map((fix) => [fix.label, fix.insert]),
        [["Usar css/style.css", "../css/style.css"], ["Usar temas/style.css", "../temas/style.css"]]);
});

test("links that leave the project, jump within a page or work are not reported", () => {
    const project = site();
    addFile(project, "", "links.html", '<link rel="stylesheet" href="https://example.com/a.css"><a href="#topo">topo</a><a href="index.html">início</a>');
    assert.deepEqual(brokenLinks(project), []);
});

test("a page without CSS gets an offer to link it, never an error", () => {
    const project = site();
    addFile(project, "", "extra.html", "<html>\n<head>\n<title>Extra</title>\n</head>\n<body></body>\n</html>");
    addFile(project, "", "inline.html", "<html><head><style>h1 { color: red; }</style></head></html>");
    const [finding] = unstyledPages(project);
    assert.equal(finding.file, "extra.html");
    assert.match(finding.text, /Quer ligar css\/style\.css a esta página\?/);
    const text = project.entries["extra.html"].text;
    const fix = finding.fixes[0];
    assert.match(text.slice(0, fix.from) + fix.insert + text.slice(fix.to), /<link rel="stylesheet" href="css\/style\.css">\n<\/head>/);
});

test("CSS the browser does not recognize is reported with a suggestion the student can take", () => {
    const project = newProject("Teste");
    addFile(project, "", "a.css", "h1 {\n    colr: red;\n    color: vermelho;\n    font-size: 20;\n    margin: 10px;\n    --tema: azul;\n}");
    const found = checkProject(project, { supports }).filter((finding) => finding.kind === "css");
    assert.deepEqual(found.map((finding) => [finding.line, finding.fixes[0]?.label]), [[2, "Trocar por color"], [3, "Usar red"], [4, "Usar 20px"]]);
    assert.match(found[1].text, /O navegador não reconhece "color: vermelho"/);
});

test("HTML tags that close with another name, or never close, are reported", () => {
    const project = newProject("Teste");
    addFile(project, "", "a.html", "<body>\n<h1>Oi</h2>\n<div>\n<p>texto\n<img src=\"x.png\">\n</body>");
    const found = checkProject(project, { supports }).filter((finding) => finding.kind === "tag");
    assert.deepEqual(found.map((finding) => [finding.line, finding.fixes[0]?.label ?? null]), [[2, "Trocar por </h1>"], [3, null]]);
});

test("a Python error points at the file and line where it happened, and goes stale after an edit", () => {
    const project = fromTemplate("Jogo", "python");
    const run = { error: "Não é possível dividir por zero. (linha 2)", location: { file: "jogo.py", line: 2 }, entry: "main.py" };
    const [fresh] = checkProject(project, { supports, pythonRun: run });
    assert.deepEqual([fresh.file, fresh.line, fresh.stale], ["jogo.py", 2, false]);
    const [stale] = checkProject(project, { supports, pythonRun: { ...run, stale: true } });
    assert.match(stale.text, /Execute de novo para conferir/);
});

test("a direct question is answered first, even with problems in the project", () => {
    const project = site();
    breakLink(project, "index.html", "imagens/bit.webp", "bit.webp");
    const findings = checkProject(project, { supports: () => true });
    const reply = answer("O que é margin?", { findings, language: "html" });
    assert.equal(reply.kind, "term");
    assert.equal(reply.entry.term, "margin");
    assert.equal(reply.entry.lesson.title, "Espaçamento");
});

test("a page without color leads with the stylesheet finding, and with none, the closest lesson", () => {
    const project = site();
    breakLink(project, "index.html", "imagens/bit.webp", "bit.webp");
    breakLink(project, "paginas/sobre.html", "../css/style.css", "style.css");
    const findings = checkProject(project, { supports: () => true });
    const reply = answer("Por que minha página está sem cor?", { findings, language: "html" });
    assert.equal(reply.kind, "findings");
    assert.equal(reply.findings[0].topic, "style");
    assert.ok(reply.findings.every((finding) => finding.topic === "style"), "the broken image is not the answer");

    const none = answer("Por que minha página está sem cor?", { findings: [], language: "html" });
    assert.equal(none.kind, "nothing-found");
    assert.equal(none.lesson.title, "Cor do texto");
});

test("\"Como faço…?\" finds the word for the open file's language", () => {
    assert.equal(answer("Como faço uma lista?", { language: "html" }).entry.term, "ul");
    assert.equal(answer("Como faço uma lista?", { language: "python" }).entry.term, "list");
    assert.equal(answer("Como deixo a letra maior?", { language: "css" }).entry.term, "font-size");
    assert.equal(answer("Como coloco uma imagem?", { language: "html" }).entry.term, "img");
    assert.equal(answer("Como faço para perguntar o nome?", { language: "python" }).answer.title, "input()");
    assert.equal(answer("Como faço um link para a outra página?", { language: "html" }).entry.term, "a");
    assert.equal(answer("qual é a capital da França?", { language: "html" }).kind, "unknown");
});

const applied = (project, fix) => {
    const text = project.entries[fix.path].text;
    return text.slice(0, fix.from) + fix.insert + text.slice(fix.to);
};

test("commented-out code and attributes like data-src are not links", () => {
    const project = site();
    addFile(project, "", "teste.html", [
        "<html><head></head><body>",
        '<!-- <img src="old.png"> -->',
        '<img data-src="pending.png" src="imagens/bit.webp" alt="">',
        "</body></html>"
    ].join("\n"));
    assert.deepEqual(brokenLinks(project).filter((finding) => finding.file === "teste.html"), []);

    // A <link> inside a comment does not style the page either.
    addFile(project, "", "comentada.html", '<html><head>\n<!-- <link rel="stylesheet" href="css/style.css"> -->\n</head><body></body></html>');
    assert.ok(unstyledPages(project).some((finding) => finding.file === "comentada.html"));
});

test("Corrigir caminho changes only the path and keeps ?query and #part", () => {
    const project = site();
    addFile(project, "", "menu.html", '<a href="sobre.html?tema=azul#bio">Sobre</a>');
    const [finding] = brokenLinks(project).filter((item) => item.file === "menu.html");
    assert.equal(applied(project, finding.fixes[0]), '<a href="paginas/sobre.html?tema=azul#bio">Sobre</a>');
});

test("CSS comments are not links", () => {
    const project = site();
    project.entries["css/style.css"].text += '\n/* body { background: url("velho.png"); } */\n';
    assert.deepEqual(brokenLinks(project), []);
});

test("the topic comes from the question itself, so questions Bit cannot answer still have one", () => {
    const project = site();
    breakLink(project, "paginas/sobre.html", "../css/style.css", "style.css");
    const findings = checkProject(project, { supports: () => true });
    const kind = (question, language = "html", found = findings) => classify(answer(question, { findings: found, language }), question, language);
    assert.deepEqual(kind("O que é margin?"), { topic: "css", source: "vocabulary" });
    assert.deepEqual(kind("Como faço uma lista?", "python"), { topic: "python", source: "vocabulary" });
    assert.deepEqual(kind("Como faço uma lista?", "html"), { topic: "html", source: "vocabulary" });
    assert.deepEqual(kind("Como faço para perguntar o nome?", "python"), { topic: "python", source: "vocabulary" });
    assert.deepEqual(kind("Por que minha página está sem cor?"), { topic: "css", source: "finding" });
    assert.deepEqual(kind("meu link para sobre.html não abre", "html", []), { topic: "files", source: "lesson" });
    assert.deepEqual(kind("como faço uma tabela com colunas?"), { topic: "html", source: "fallback" });
    assert.deepEqual(kind("por que meu programa trava?", "python", []), { topic: "python", source: "lesson" });
    assert.deepEqual(kind("qual é a capital da França?"), { topic: "unknown", source: "fallback" });
});
