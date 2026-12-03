// Estúdio Web: students build a small website with HTML and CSS, or a Python program, see it as
// they type or run it, and download it. Projects are saved on this device, per student.
import { requireUser } from "./auth.js";
import { collection, db, doc, getDocs, increment, runTransaction, serverTimestamp, setDoc } from "./firebase.js";
import { $, h, toast } from "./dom.js";
import { createMascot } from "./mascot.js";
import { runPython } from "./python.js";
import { answer, classify } from "./studio-bit.js";
import { countFeedback, countQuestion, sendCounts } from "./studio-stats.js";
import { checkProject, isProblem } from "./studio-checks.js";
import { IMAGES } from "./studio-images.js";
import { previewDocument } from "./studio-preview.js";
import {
    MAX_PROJECT_BYTES, ProjectError, TEMPLATES, addFile, addFolder, addImage, childrenOf, cleanName,
    extensionOf, folderOf, foldersFor, fromTemplate, has, isFolder, moveTo, nameOf, pagesOf, pythonFilesOf, remove, resolve,
    setName, setText, sizeOf
} from "./studio-project.js";
import { deleteProject, deviceStore, listProjects, loadProject, saveProject } from "./studio-store.js";
import { isClean, syncAll, syncOf, syncProject, tooBigToSync } from "./studio-sync.js";
import { zipProject } from "./studio-zip.js";
import {
    EditorState, EditorView, HighlightStyle, autocompletion, bracketMatching, closeBrackets, closeBracketsKeymap,
    completionKeymap, css, defaultKeymap, drawSelection, highlightActiveLine, highlightActiveLineGutter,
    highlightSelectionMatches, history as editHistory, historyKeymap, html, indentOnInput, indentWithTab, keymap,
    lineNumbers, python, redo, syntaxHighlighting, tags, undo
} from "./codemirror.js";

const user = await requireUser();
const uid = user.uid;

const ui = {
    projects: $("projects"),
    workspace: $("workspace"),
    tree: $("tree"),
    tabs: $("file-tabs"),
    editor: $("editor"),
    imageView: $("image-view"),
    noFile: $("no-file"),
    pageSelect: $("page-select"),
    preview: $("preview"),
    saveState: $("save-state")
};

const bit = createMascot({ className: "is-studio" });
$("bit").append(bit.root);

// Bit's bubble goes away after a while, so it never covers the preview for long.
let quiet = 0;
async function speak(text) {
    clearTimeout(quiet);
    await bit.say(text);
    quiet = setTimeout(() => bit.hush(), 8000);
}

// ---------- dialogs ----------

const dialog = $("dialog");

// Shows the dialog and resolves to the confirmed value, or null when cancelled.
// `read()` returns the value or throws a ProjectError, whose message is shown under the fields.
function ask({ title, text = "", body = [], confirm = "OK", danger = false, read = () => true }) {
    $("dialog-title").textContent = title;
    $("dialog-text").textContent = text;
    $("dialog-text").hidden = !text;
    $("dialog-body").replaceChildren(...body);
    $("dialog-error").textContent = "";
    $("dialog-confirm").textContent = confirm;
    $("dialog-confirm").className = danger ? "button is-danger" : "button";
    dialog.showModal();
    // Enter confirms, so a dialog that deletes something starts on Cancelar instead.
    if (danger) dialog.querySelector('[value="cancel"]').focus();
    else body.map((element) => element.matches?.("input") ? element : element.querySelector?.("input[type=text]")).find(Boolean)?.select();

    return new Promise((resolve) => {
        const onSubmit = (event) => {
            if (event.submitter?.value !== "ok") return;
            try {
                const value = read();
                if (value == null) return event.preventDefault();
                finish(value);
            } catch (error) {
                event.preventDefault();
                $("dialog-error").textContent = error instanceof ProjectError ? error.message : "Algo deu errado. Tente de novo.";
                if (!(error instanceof ProjectError)) console.error(error);
            }
        };
        const onClose = () => finish(null);
        const finish = (value) => {
            $("dialog-form").removeEventListener("submit", onSubmit);
            dialog.removeEventListener("close", onClose);
            if (dialog.open) dialog.close();
            resolve(value);
        };
        $("dialog-form").addEventListener("submit", onSubmit);
        dialog.addEventListener("close", onClose);
    });
}

const textField = (label, value = "", placeholder = "") => {
    const input = h("input", { type: "text", value, placeholder, autocomplete: "off", spellcheck: false, autocapitalize: "off" });
    return { input, element: h("label", { className: "field" }, h("span", { textContent: label }), input) };
};

// ---------- projects list ----------

let project = null;

function showProjects() {
    // Never leave a site whose latest changes are not saved: the student keeps the editor,
    // with a way to retry or to download what they have.
    if (project && !flushSave()) return showSaveProblem();
    stopProgram();
    project = null;
    history.replaceState(null, "", location.pathname);
    ui.workspace.hidden = true;
    ui.projects.hidden = false;
    $("project-head").hidden = true;
    $("project-actions").hidden = true;
    document.body.dataset.screen = "projects";
    renderProjectList();
    speak("Oi! Aqui você cria sites de verdade. Escolha um site ou crie um novo.");
}

function renderProjectList() {
    const items = listProjects(localStorage, uid);
    $("project-empty").hidden = items.length > 0;
    $("project-list").replaceChildren(...items.map((item) => h("li", { className: "project-card" },
        h("button", { className: "project-open", type: "button", onclick: () => openProject(item.id) },
            h("strong", { textContent: item.name }),
            h("span", { className: "muted", textContent: `Editado em ${new Date(item.updated).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` })),
        h("button", {
            className: "tool", type: "button", title: "Excluir site", ariaLabel: `Excluir ${item.name}`,
            onclick: () => confirmDeleteProject(item)
        }, icon("M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3")))));
}

async function confirmDeleteProject(item) {
    const stored = loadProject(localStorage, uid, item.id);
    const sync = stored && syncOf(stored);
    const inAccount = sync && (sync.revision > 0 || sync.pending);
    const ok = await ask({
        title: `Excluir "${item.name}"?`,
        text: inAccount
            ? "Este site será apagado da sua conta e dos seus outros aparelhos quando houver conexão."
            : "O site e todos os arquivos dele serão apagados deste aparelho.",
        confirm: "Excluir",
        danger: true
    });
    if (!ok) return;
    if (!stored || (!sync.revision && !sync.pending)) deleteProject(localStorage, uid, item.id); // never reached the account
    else {
        // Hidden here at once; the account is told when it can be, so other devices drop it too.
        saveProject(localStorage, uid, { ...stored, sync: { ...sync, deleted: true } });
        syncSoon(0);
    }
    renderProjectList();
}

async function createProject() {
    const name = textField("Nome do site", "", "Meu site");
    const choices = Object.entries(TEMPLATES).map(([key, template], i) => h("label", { className: "choice" },
        h("input", { type: "radio", name: "template", value: key, checked: key === "site" || (i === 0 && !TEMPLATES.site) }),
        h("span", { textContent: template.label })));
    const created = await ask({
        title: "Novo site",
        body: [name.element, h("fieldset", { className: "choices" }, h("legend", { textContent: "Começar com" }), ...choices)],
        confirm: "Criar",
        read: () => fromTemplate(name.input.value.trim() || "Meu site", choices.find((c) => c.querySelector("input").checked).querySelector("input").value)
    });
    if (!created) return;
    try {
        saveProject(localStorage, uid, created);
    } catch (error) {
        console.error(error);
        return toast("Não há espaço neste aparelho para salvar um novo site.", "error");
    }
    openProject(created.id);
    syncSoon(0);
}

// ---------- workspace ----------

const states = new Map();      // path -> EditorState, so each file keeps its own undo history
let openTabs = [];
let activePath = null;
let selectedFolder = "";
let previewPage = null;
let previewHash = "";
const collapsed = new Set();
const uiKey = () => `encoder-studio:${uid}:open:${project.id}`;

function openProject(id) {
    const loaded = loadProject(localStorage, uid, id);
    if (!loaded) {
        toast("Não encontramos esse site neste aparelho.", "error");
        return showProjects();
    }
    project = loaded;
    states.clear();
    collapsed.clear();
    history.replaceState(null, "", `#${project.id}`);
    ui.projects.hidden = true;
    ui.workspace.hidden = false;
    $("project-head").hidden = false;
    $("project-actions").hidden = false;
    $("project-name").textContent = project.name;
    document.body.dataset.screen = "workspace";
    unsaved = false;
    setSaveState("saved");
    showSyncState();

    let saved = {};
    try {
        saved = JSON.parse(sessionStorage.getItem(uiKey())) ?? {};
    } catch {}
    openTabs = (saved.tabs ?? []).filter((path) => has(project, path) && !isFolder(project, path));
    const first = saved.active && has(project, saved.active) ? saved.active
        : ["index.html", "main.py"].find((path) => has(project, path)) ?? pagesOf(project)[0] ?? Object.keys(pythonFilesOf(project))[0];
    previewPage = pagesOf(project).includes(saved.page) ? saved.page : first && extensionOf(first) === "html" ? first : pagesOf(project)[0] ?? null;
    activePath = null;
    runPath = null;
    pythonRun = null;
    lastAnswer = null;
    $("bit-question").value = "";
    resultMode = "page";
    clearConsole();
    if (first) openFile(first);
    else renderFiles();
    renderPreview();
    refreshChecks();
    showPane(saved.pane ?? "code");
    speak("Escreva no código e veja o resultado ao lado. Toque em mim se quiser uma dica!");
}

function rememberOpen() {
    if (!project) return;
    try {
        sessionStorage.setItem(uiKey(), JSON.stringify({ tabs: openTabs, active: activePath, page: previewPage, pane: document.body.dataset.pane }));
    } catch {}
}

function renderFiles() {
    renderTree();
    renderTabs();
    renderPageSelect();
}

function renderTree() {
    const rows = [];
    const walk = (folder, depth) => {
        for (const path of childrenOf(project, folder)) {
            const folderRow = isFolder(project, path);
            const open = folderRow && !collapsed.has(path);
            rows.push(h("li", {
                className: `tree-row${path === activePath ? " is-active" : ""}${folderRow && path === selectedFolder ? " is-selected" : ""}`,
                role: "treeitem",
                ariaExpanded: folderRow ? String(open) : null
            },
            h("button", {
                className: "tree-item", type: "button", style: `--depth:${depth}`,
                onclick: () => folderRow ? toggleFolder(path) : openFile(path)
            }, fileIcon(path, folderRow, open), h("span", { textContent: nameOf(path) })),
            h("button", { className: "tool tree-more", type: "button", title: "Renomear ou excluir", ariaLabel: `Opções de ${nameOf(path)}`, onclick: () => itemMenu(path) },
                icon("M5 12h.01M12 12h.01M19 12h.01"))));
            if (open) walk(path, depth + 1);
        }
    };
    walk("", 0);
    ui.tree.replaceChildren(...rows);
}

function toggleFolder(path) {
    if (selectedFolder === path && !collapsed.has(path)) collapsed.add(path);
    else collapsed.delete(path);
    selectedFolder = path;
    renderTree();
}

// New files go into the selected folder: the one last tapped, or the folder of the open file.
const targetFolder = () => isFolder(project, selectedFolder) ? selectedFolder : "";

async function itemMenu(path) {
    const entryName = textField("Nome", nameOf(path));
    const folderPick = h("select", {}, foldersFor(project, path).map((folder) => h("option", {
        value: folder, textContent: folder ? `${folder}/` : "Arquivos (fora das pastas)", selected: folder === folderOf(path)
    })));
    const folderField = h("label", { className: "field" }, h("span", { textContent: "Mover para" }), folderPick);
    let action = "rename";
    const removeButton = h("button", {
        className: "button is-danger is-small dialog-remove", type: "button", textContent: "Excluir",
        onclick: () => {
            action = "delete";
            $("dialog-form").requestSubmit($("dialog-confirm"));
        }
    });
    const result = await ask({
        title: nameOf(path),
        body: [entryName.element, folderField, removeButton],
        confirm: "Salvar",
        read: () => action === "delete"
            ? { action: "delete" }
            : { action: "move", path: moveTo(project, path, folderPick.value, cleanName(entryName.input.value) || nameOf(path)) }
    });
    if (!result) return;
    if (result.action === "delete") {
        const what = isFolder(project, path) ? "A pasta e tudo dentro dela serão apagados." : "O arquivo será apagado.";
        if (!await ask({ title: `Excluir "${nameOf(path)}"?`, text: what, confirm: "Excluir", danger: true })) return;
        const inside = (key) => key === path || key.startsWith(`${path}/`);
        remove(project, path);
        openTabs = openTabs.filter((tab) => !inside(tab));
        for (const key of [...states.keys()]) if (inside(key)) states.delete(key);
        if (activePath && inside(activePath)) activePath = null;
        if (previewPage && inside(previewPage)) previewPage = pagesOf(project)[0] ?? null;
        if (runPath && inside(runPath)) runPath = null;
        if (inside(selectedFolder)) selectedFolder = folderOf(path);
    } else {
        const target = result.path;
        const moved = (key) => key === path ? target : key.startsWith(`${path}/`) ? target + key.slice(path.length) : key;
        openTabs = openTabs.map(moved);
        for (const [key, state] of [...states]) {
            states.delete(key);
            // The editor's language comes from the extension, so a file renamed from .html to .css starts over.
            if (extensionOf(moved(key)) === extensionOf(key)) states.set(moved(key), state);
        }
        if (activePath) activePath = moved(activePath);
        if (previewPage) previewPage = moved(previewPage);
        if (runPath) runPath = moved(runPath);
        selectedFolder = moved(selectedFolder);
        for (let folder = folderOf(target); folder; folder = folderOf(folder)) collapsed.delete(folder);
        if (folderOf(target) !== folderOf(path) && !isFolder(project, target)) {
            speak("Arquivo movido! Se alguma página usa esse arquivo, confira o caminho no link.");
        }
    }
    changed();
    if (!activePath && openTabs.length) openFile(openTabs.at(-1));
    else showActive();
}

async function newFile() {
    const folder = targetFolder();
    const field = textField(`Nome do arquivo${folder ? ` em ${folder}/` : ""}`, "", "pagina.html");
    const path = await ask({
        title: "Novo arquivo",
        text: "Termine o nome com .html para uma página, .css para estilos ou .py para Python.",
        body: [field.element],
        confirm: "Criar",
        read: () => addFile(project, folder, cleanName(field.input.value), starterFor(cleanName(field.input.value)))
    });
    if (!path) return;
    changed();
    openFile(path);
    view.focus(); // ready to type in the new file
}

const starterFor = (name) => ({
    html: `<!DOCTYPE html>\n<html lang="pt-BR">\n<head>\n    <meta charset="utf-8">\n    <title>${name.replace(/\.html$/, "")}</title>\n</head>\n<body>\n    \n</body>\n</html>\n`,
    py: 'print("Olá!")\n'
})[extensionOf(name)] ?? "";

async function newFolder() {
    const folder = targetFolder();
    const field = textField(`Nome da pasta${folder ? ` em ${folder}/` : ""}`, "", "imagens");
    const path = await ask({
        title: "Nova pasta",
        body: [field.element],
        confirm: "Criar",
        read: () => addFolder(project, folder, cleanName(field.input.value))
    });
    if (!path) return;
    selectedFolder = path;
    collapsed.delete(path);
    changed();
}

async function newImage() {
    const folder = targetFolder();
    let picked = IMAGES[0];
    const grid = h("div", { className: "image-grid", role: "radiogroup", ariaLabel: "Imagens" }, IMAGES.map((image, i) => h("label", { className: "image-choice" },
        h("input", { type: "radio", name: "image", checked: i === 0, onchange: () => { picked = image; field.input.value = image.name; } }),
        h("img", { src: image.asset, alt: "" }),
        h("span", { textContent: image.label }))));
    const field = textField(`Nome${folder ? ` em ${folder}/` : ""}`, picked.name);
    const path = await ask({
        title: "Adicionar imagem",
        body: [grid, field.element],
        confirm: "Adicionar",
        read: () => addImage(project, folder, cleanName(field.input.value) || picked.name, picked.asset)
    });
    if (!path) return;
    changed();
    openFile(path);
    speak(`Para mostrar a imagem numa página, use <img src="${path}" alt="...">. Se a página estiver em outra pasta, comece com ../`);
}

// ---------- editor ----------

const editorTheme = EditorView.theme({
    "&": { height: "100%", fontSize: "15px", backgroundColor: "var(--code-bg)", color: "var(--code-text)" },
    ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.6" },
    ".cm-content": { caretColor: "#ffd166", padding: "10px 0" },
    ".cm-cursor": { borderLeftColor: "#ffd166", borderLeftWidth: "2px" },
    ".cm-gutters": { backgroundColor: "var(--code-bg)", color: "var(--code-muted)", border: "none" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "rgb(255 255 255 / 5%)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "rgb(96 140 255 / 35%) !important" },
    ".cm-matchingBracket": { backgroundColor: "rgb(255 209 102 / 25%)", outline: "none" },
    ".cm-tooltip": { border: "1px solid var(--border)", borderRadius: "10px", overflow: "hidden" },
    ".cm-tooltip-autocomplete > ul > li": { fontFamily: "var(--mono)", padding: "4px 10px" }
}, { dark: true });

const highlight = HighlightStyle.define([
    { tag: [tags.tagName, tags.angleBracket], color: "#ff8fa3" },
    { tag: tags.attributeName, color: "#ffd166" },
    { tag: [tags.attributeValue, tags.string], color: "#9be38a" },
    { tag: tags.comment, color: "#8a97b8", fontStyle: "italic" },
    { tag: [tags.propertyName], color: "#7cc7ff" },
    { tag: [tags.number, tags.unit, tags.color, tags.atom, tags.keyword], color: "#ffb86b" },
    { tag: [tags.className, tags.labelName], color: "#c8a6ff" },
    { tag: tags.definitionKeyword, color: "#ff8fa3" }
]);

const baseExtensions = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    editHistory(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    highlightSelectionMatches(),
    syntaxHighlighting(highlight),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ autocapitalize: "off", autocorrect: "off", spellcheck: "false", "aria-label": "Código" }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
    editorTheme,
    EditorView.updateListener.of((update) => {
        if (!activePath || !states.has(activePath)) return;
        // Keep the stored state current, so renaming or moving the open file never brings back an older one.
        states.set(activePath, update.state);
        if (!update.docChanged) return;
        if (extensionOf(activePath) === "py") pythonEdits += 1;
        setText(project, activePath, update.state.doc.toString());
        changed({ tree: false });
    })
];

const view = new EditorView({ parent: ui.editor });

function stateFor(path) {
    if (!states.has(path)) {
        states.set(path, EditorState.create({
            doc: project.entries[path].text,
            extensions: [...baseExtensions, { css, py: python }[extensionOf(path)]?.() ?? html()]
        }));
    }
    return states.get(path);
}

function openFile(path) {
    activePath = path;
    selectedFolder = folderOf(path);
    for (let folder = folderOf(path); folder; folder = folderOf(folder)) collapsed.delete(folder);
    if (!openTabs.includes(path)) openTabs.push(path);
    if (extensionOf(path) === "html") {
        previewPage = path;
        previewHash = "";
        renderPreview();
    }
    // A Python file shows the console and becomes what Executar runs; HTML and CSS bring back the page.
    if (extensionOf(path) === "py") {
        runPath = path;
        resultMode = "console";
    } else if (extensionOf(path) !== "png" && extensionOf(path) !== "webp") resultMode = "page";
    showResult();
    showActive();
    if (matchMedia("(max-width: 899px)").matches && document.body.dataset.pane === "files") showPane("code");
}

function showActive() {
    const entry = activePath && project.entries[activePath];
    ui.editor.hidden = entry?.type !== "file";
    ui.imageView.hidden = entry?.type !== "image";
    ui.noFile.hidden = Boolean(entry);
    $("symbols").hidden = entry?.type !== "file";
    if (entry?.type === "file") {
        view.setState(stateFor(activePath));
        renderSymbols(extensionOf(activePath));
    } else if (entry?.type === "image") {
        $("image-view-img").src = entry.asset;
        $("image-view-caption").textContent = activePath;
    }
    renderFiles();
    rememberOpen();
}

function closeTab(path) {
    const index = openTabs.indexOf(path);
    openTabs.splice(index, 1);
    if (path === activePath) {
        activePath = openTabs[Math.min(index, openTabs.length - 1)] ?? null;
        if (activePath) return openFile(activePath);
    }
    showActive();
}

function renderTabs() {
    ui.tabs.replaceChildren(...openTabs.map((path) => h("div", { className: `file-tab${path === activePath ? " is-active" : ""}`, role: "presentation" },
        h("button", { type: "button", role: "tab", ariaSelected: String(path === activePath), title: path, onclick: () => openFile(path) },
            fileIcon(path, false), h("span", { textContent: nameOf(path) })),
        h("button", { className: "tab-close", type: "button", ariaLabel: `Fechar ${nameOf(path)}`, onclick: () => closeTab(path) }, icon("M6 6l12 12M18 6L6 18")))));
}

// A row of the symbols HTML and CSS need most, for tablet keyboards that hide them.
const SYMBOLS = {
    html: ["<", ">", "/", "=", "\"", "!", "-"],
    css: ["{", "}", ":", ";", "#", ".", "-", "%"],
    py: [":", "(", ")", "\"", "=", "[", "]", "#", "_"]
};

function renderSymbols(language) {
    const keepKeyboard = (event) => event.preventDefault(); // tapping here must not close the tablet keyboard
    const command = (symbol, title, run) => h("button", {
        className: "is-command", type: "button", title, ariaLabel: title, onpointerdown: keepKeyboard,
        onclick: () => { run(view); view.focus(); }
    }, symbol);
    $("symbols").replaceChildren(
        command(icon("M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3"), "Desfazer", undo),
        command(icon("M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3"), "Refazer", redo),
        ...SYMBOLS[language].map((symbol) => h("button", {
            type: "button", textContent: symbol, onpointerdown: keepKeyboard,
            onclick: () => {
                view.dispatch(view.state.replaceSelection(symbol), { scrollIntoView: true, userEvent: "input.type" });
                view.focus();
            }
        })));
}

// ---------- preview ----------

function renderPageSelect() {
    const pages = pagesOf(project);
    ui.pageSelect.replaceChildren(...pages.map((path) => h("option", { value: path, textContent: path, selected: path === previewPage })));
    ui.pageSelect.disabled = !pages.length;
}

let previewTimer = 0;
function renderPreview() {
    clearTimeout(previewTimer);
    if (!previewPage || !has(project, previewPage)) previewPage = pagesOf(project)[0] ?? null;
    ui.preview.srcdoc = previewPage
        ? previewDocument(project, previewPage, { origin: location.origin, hash: previewHash })
        : "<p style='font-family:sans-serif;color:#5f6a85;padding:16px'>Crie um arquivo .html para ver o resultado.</p>";
}

addEventListener("message", (event) => {
    if (event.source !== ui.preview.contentWindow || !project) return;
    const { studio, path, hash, href } = event.data ?? {};
    if (studio === "open" && has(project, path)) {
        previewPage = path;
        previewHash = hash || "";
        renderPreview();
        renderPageSelect();
        rememberOpen();
    } else if (studio === "blocked") {
        const target = resolve(previewPage, String(href ?? ""));
        toast(target ? `Não existe "${target.path}" neste projeto.` : "Links para outros sites funcionam no site baixado.", target ? "error" : "info");
    }
});

// ---------- Python console ----------

const consoleOut = $("console");
let runPath = null;        // the .py file Executar runs: the last one opened
let resultMode = "page";   // "page" shows the website preview, "console" the Python console
let running = null;        // the AbortController of the run in progress

function showResult() {
    const python = resultMode === "console";
    $("page-head").hidden = python;
    ui.preview.hidden = python;
    $("console-head").hidden = !python;
    consoleOut.hidden = !python;
    $("run-label").textContent = runPath ? `Executar ${nameOf(runPath)}` : "Executar";
    $("run").disabled = Boolean(running) || !runPath;
    $("stop").hidden = !running;
    if (python && !running && !consoleOut.childNodes.length) clearConsole();
}

function clearConsole() {
    consoleOut.replaceChildren(h("span", { className: "is-hint", textContent: runPath ? `Toque em Executar para rodar ${nameOf(runPath)}.` : "" }));
}

async function runProgram() {
    if (running || !runPath || !has(project, runPath)) return;
    flushSave();
    const controller = new AbortController();
    running = controller;
    const target = runPath;
    consoleOut.replaceChildren();
    showResult();
    bit.hush();
    let shown = 0;
    const tail = () => consoleOut.textContent.endsWith("\n") || !consoleOut.textContent ? "" : "\n";

    // input(): the prompt and a field to type into, inline like a terminal.
    const ask = (prompt) => new Promise((resolve) => {
        const field = h("input", {
            className: "console-input", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: false,
            ariaLabel: prompt.trim() || "Digite a resposta e aperte Enter", placeholder: "Enter"
        });
        field.addEventListener("keydown", (event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            field.replaceWith(`${field.value}\n`);
            resolve(field.value);
        });
        controller.signal.addEventListener("abort", () => field.replaceWith("\n"), { once: true });
        consoleOut.append(prompt, field);
        field.focus();
    });

    try {
        const files = pythonFilesOf(project);
        const result = await runPython(files[target], {
            files,
            entry: target,
            normalize: false, // run exactly the text the downloaded project holds
            input: ask,
            signal: controller.signal,
            // onOutput gets everything printed so far; only the new part is added
            onOutput: (text) => {
                consoleOut.append(text.slice(shown));
                shown = text.length;
            }
        });
        pythonRun = result.error ? { error: result.error, location: result.location, entry: target, edits: pythonEdits } : null;
        refreshChecks();
        if (result.stopped) consoleOut.append(h("span", { className: "is-hint", textContent: `${tail()}Execução parada.` }));
        else if (result.error) {
            const where = result.location;
            consoleOut.append(h("span", { className: "is-error", textContent: `${tail()}${result.error}` }));
            if (where) {
                consoleOut.append("\n", h("button", {
                    className: "console-goto", type: "button", textContent: `Ver ${where.file}, linha ${where.line}`,
                    onclick: () => goTo(where.file, where.line)
                }));
                speak(`O erro está em ${where.file}, linha ${where.line}. Toque em mim para ver.`);
            }
        }
        else if (!consoleOut.textContent) consoleOut.append(h("span", { className: "is-hint", textContent: "(sem saída)" }));
    } catch (error) {
        console.error(error);
        consoleOut.append(h("span", { className: "is-error", textContent: `${tail()}Não foi possível carregar o Python. Verifique sua conexão.` }));
    } finally {
        running = null;
        showResult();
    }
}

function stopProgram() {
    running?.abort();
}

// ---------- saving ----------

let saveTimer = 0;
let unsaved = false; // changes not yet stored on the device, whether a save is scheduled or one failed
let warnedSize = false;

function setSaveState(state) {
    ui.saveState.dataset.state = state;
    ui.saveState.textContent = {
        saved: "Salvo neste aparelho",
        saving: "Salvando...",
        error: "Não foi possível salvar",
        cloud: "Salvo na sua conta",
        sending: "Enviando para a sua conta...",
        paused: "Só neste aparelho: grande demais para a conta"
    }[state];
    $("save-problem").hidden = state !== "error";
}

// Where the open site is saved: in the account, or so far only on this device.
function showSyncState() {
    if (!project || ui.saveState.dataset.state === "error" || unsaved) return;
    setSaveState(syncing ? "sending" : tooBigToSync(project) ? "paused" : isClean(project) ? "cloud" : "saved");
}

// Saves now if anything is unsaved. Returns false when the device refused, and the changes stay unsaved.
function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!unsaved || !project) return true;
    try {
        saveProject(localStorage, uid, project);
        unsaved = false;
        setSaveState("saved");
        showSyncState();
        return true;
    } catch (error) {
        console.error(error);
        setSaveState("error");
        return false;
    }
}

function showSaveProblem() {
    setSaveState("error");
    speak("Não consegui guardar suas últimas mudanças neste aparelho. Tente de novo ou baixe o site para não perder nada.");
}

// Something in the project changed: save soon and refresh what shows it.
function changed({ tree = true } = {}) {
    unsaved = true;
    if (ui.saveState.dataset.state !== "error") setSaveState("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (!flushSave()) showSaveProblem(); }, 400);
    if (tree) renderFiles();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 300);
    scheduleChecks();
    syncSoon();
    const big = sizeOf(project) > MAX_PROJECT_BYTES;
    if (big && !warnedSize) toast("Seu site está ficando grande demais. Divida em arquivos menores ou apague o que não usa.", "error");
    warnedSize = big;
}

addEventListener("pagehide", () => {
    flushSave();
    syncSoon(0); // best effort: whatever does not reach the account now is sent the next time Estúdio opens
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushSave(); });
// Closing the tab or leaving for another page with changes the device refused: let the browser ask first.
addEventListener("beforeunload", (event) => { if (!flushSave()) event.preventDefault(); });

// ---------- the student's account ----------
// Every change is saved on this device first (above); here it is sent to the account, so the
// site opens on other devices too. See studio-sync.js for how conflicts and deletes are settled.

const FIRESTORE = { collection, doc, getDocs, runTransaction, serverTimestamp };
const device = deviceStore(localStorage, uid);
let syncing = false;
let syncTimer = 0;
let syncAgain = false;

// The device as sync sees it. The open site is read from memory, so typing not yet saved counts.
const syncStore = {
    ids: device.ids,
    get: (id) => project?.id === id ? project : device.get(id),
    put(next) {
        if (project?.id !== next.id) return device.put(next);
        if (next.entries === project.entries && next.name === project.name) {
            project.sync = next.sync; // only what the account knows changed
            device.put(project);
        } else {
            device.put(next);
            reopened.add(next.id); // the account's version replaced the open one
        }
    },
    remove(id) {
        device.remove(id);
        if (project?.id === id) reopened.add(id);
    }
};
const reopened = new Set();

function syncSoon(delay = 2000) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, delay);
}

async function syncNow({ everything = false } = {}) {
    if (syncing) {
        syncAgain = true;
        return;
    }
    if (navigator.onLine === false) return;
    if (!flushSave() && project) return; // the device comes first
    syncing = true;
    showSyncState();
    const run = async () => {
        const results = everything || !project
            ? await syncAll(FIRESTORE, db, uid, syncStore)
            : [{ id: project.id, ...await syncProject(FIRESTORE, db, uid, syncStore, project.id) }];
        afterSync(results);
    };
    try {
        // One tab at a time, so two tabs never send the same save.
        await (navigator.locks?.request(`encoder-studio-sync:${uid}`, run) ?? run());
    } catch (error) {
        console.warn("Could not reach the account; the work stays on this device", error);
    } finally {
        syncing = false;
        showSyncState();
        if (syncAgain || (project && !isClean(project) && !tooBigToSync(project))) {
            syncAgain = false;
            syncSoon();
        }
    }
}

const warnedTooBig = new Set();

function afterSync(results) {
    const openId = project?.id;
    const paused = results.find((result) => result.id === openId && result.status === "paused");
    if (paused && !warnedTooBig.has(openId)) {
        warnedTooBig.add(openId);
        speak("Este site passou de 200 KB, o limite para guardar na sua conta. Ele continua salvo neste aparelho e você pode baixá-lo. Apague o que não usa para voltar a guardar na conta.");
    }
    if (openId && reopened.has(openId)) {
        // The open site changed under the student: show the copy with their latest text, if one was
        // made, or else the account's version (or the list, if it was deleted elsewhere).
        const copy = results.find((result) => result.id === openId)?.copy;
        project = null;
        if (copy && loadProject(localStorage, uid, copy)) openProject(copy);
        else if (loadProject(localStorage, uid, openId)) openProject(openId);
        else showProjects();
    }
    reopened.clear();
    if (!project) renderProjectList();
    // Said last, so opening the copy does not talk over it.
    const notices = results.map((result) => result.notice).filter(Boolean);
    if (notices.length) speak(notices.join(" "));
}

addEventListener("online", () => syncNow({ everything: true }));

// ---------- download ----------

async function download() {
    flushSave();
    const button = $("download");
    button.ariaBusy = "true";
    try {
        const folder = cleanName(project.name) || "meu-site";
        const bytes = await zipProject(project, folder, async (asset) => {
            const response = await fetch(asset);
            if (!response.ok) throw new Error(`Could not load ${asset}`);
            return new Uint8Array(await response.arrayBuffer());
        });
        const link = h("a", { href: URL.createObjectURL(new Blob([bytes], { type: "application/zip" })), download: `${folder}.zip` });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
        speak(pagesOf(project).length
            ? "Pronto! Abra o arquivo .zip, entre na pasta e abra o index.html no navegador."
            : "Pronto! Para rodar no computador, instale o Python 3, abra a pasta e digite: python main.py");
    } catch (error) {
        console.error(error);
        toast("Não foi possível baixar agora. Tente de novo.", "error");
    } finally {
        button.ariaBusy = null;
    }
}

// ---------- layout on small screens ----------

function showPane(pane) {
    document.body.dataset.pane = pane;
    for (const tab of document.querySelectorAll(".pane-tabs [data-pane]")) tab.ariaSelected = String(tab.dataset.pane === pane);
    rememberOpen();
}

// ---------- Bit ----------

const TIPS = [
    "Toque em um arquivo à esquerda para abrir. O resultado aparece em Resultado.",
    "Para ligar o CSS a uma página, coloque <link rel=\"stylesheet\" href=\"css/style.css\"> dentro do <head>.",
    "Numa página dentro de uma pasta, use ../ para voltar uma pasta. Por exemplo: ../css/style.css",
    "Links entre páginas funcionam no Resultado. Experimente clicar em um!",
    "Tudo fica salvo neste aparelho. Toque em Baixar para levar o site para qualquer computador.",
    "Em Python, um arquivo pode usar outro: em main.py, escreva import jogo para usar as funções de jogo.py.",
    "O botão Executar roda o arquivo .py que você abriu por último. Para rodar o programa todo, abra o main.py."
];
let tip = 0;

// ---------- Bit's help ----------

let findings = [];
let pythonRun = null;     // the last run that ended with an error: { error, location, entry, edits }
let pythonEdits = 0;      // edits to .py files, to tell when that error may already be fixed
let lastAnswer = null;
let checkTimer = 0;
const panel = $("bit-panel");

function scheduleChecks() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(refreshChecks, 500);
}

function refreshChecks() {
    clearTimeout(checkTimer);
    if (!project) return;
    findings = checkProject(project, { pythonRun: pythonRun && { ...pythonRun, stale: pythonEdits !== pythonRun.edits } });
    const problems = findings.filter(isProblem).length;
    for (const badge of [$("bit-count"), $("bit-count-bar")]) {
        badge.hidden = !problems;
        badge.textContent = problems;
    }
    $("bit-count").ariaLabel = `${problems} problema${problems === 1 ? "" : "s"}`;
    if (!panel.hidden) renderPanel();
}

function openPanel(open = panel.hidden) {
    if (!project) return speak(TIPS[0]);
    panel.hidden = !open;
    $("bit-open").ariaExpanded = String(open);
    if (open) {
        tip += 1;
        bit.hush();
        refreshChecks();
        renderPanel();
    }
}

const languageOfActive = () => ({ py: "python", css: "css" })[extensionOf(activePath ?? "")] ?? "html";

function renderPanel() {
    $("bit-answer").replaceChildren(...(lastAnswer
        ? [...renderAnswer(lastAnswer), feedbackRow(lastAnswer)]
        : [h("p", { className: "muted", textContent: `Dica: ${TIPS[tip % TIPS.length]}` })]));
    // What the answer already shows is not listed twice.
    const answered = new Set(lastAnswer?.kind === "findings" ? lastAnswer.ids : []);
    const others = findings.filter((finding) => !answered.has(finding.id));
    $("bit-findings").replaceChildren(...(others.length
        ? others.map(renderFinding)
        : findings.length ? [] : [h("li", { className: "finding is-clear", textContent: "Não encontrei nenhum problema. Continue assim!" })]));
    panel.querySelector(".bit-section").hidden = !others.length && findings.length > 0;
}

function renderFinding(finding) {
    const where = finding.line ? `${finding.file} · linha ${finding.line}` : finding.file;
    return h("li", { className: `finding is-${finding.kind}${finding.stale ? " is-stale" : ""}` },
        h("button", { className: "finding-where", type: "button", textContent: where, title: "Abrir no código", onclick: () => goTo(finding.file, finding.line) }),
        h("p", { textContent: finding.text }),
        finding.fixes.length ? h("div", { className: "finding-fixes" }, finding.fixes.map((fix) => h("button", {
            className: "button is-small", type: "button", textContent: fix.label, onclick: () => applyFix(finding.id, fix.label)
        }))) : null);
}

function renderAnswer(reply) {
    const lessonLink = (lesson, prefix) => h("a", { className: "bit-lesson", href: `lesson.html?id=${lesson.id}`, target: "_blank", rel: "noopener", textContent: `${prefix}: ${lesson.title}` });
    switch (reply.kind) {
        case "term": {
            const { entry } = reply;
            return [
                h("h4", {}, h("code", { textContent: entry.term }), ` ${entry.meaning}`),
                ...entry.lines.map((line) => h("p", { textContent: line })),
                entry.example ? h("pre", { textContent: entry.example }) : null,
                lessonLink(entry.lesson, "Ver a lição")
            ];
        }
        case "extra":
            return [h("h4", {}, h("code", { textContent: reply.answer.title })), h("p", { textContent: reply.answer.text }), h("pre", { textContent: reply.answer.example })];
        case "findings": {
            const current = findings.filter((finding) => reply.ids.includes(finding.id));
            if (!current.length) return [h("p", { textContent: "Parece que isso já foi resolvido. Olhe o Resultado de novo!" })];
            return [h("p", { textContent: current.length === 1 ? "Acho que encontrei o motivo:" : "Acho que encontrei o motivo. Comece pelo primeiro:" }),
                h("ul", { className: "bit-findings" }, current.map(renderFinding))];
        }
        case "nothing-found":
            return [h("p", { textContent: "Não encontrei nada no seu projeto que explique isso." }), reply.lesson ? lessonLink(reply.lesson, "A lição mais próxima") : null];
        default:
            return [h("p", { textContent: "Ainda não sei responder isso. Tente perguntar \"O que é margin?\" ou \"Como faço uma lista?\"." })];
    }
}

function askBit(question) {
    refreshChecks();
    const reply = answer(question, { findings, language: languageOfActive() });
    // Only the kind of question and of answer is counted, never the question (studio-stats.js).
    const category = classify(reply, question, languageOfActive());
    countQuestion(localStorage, category);
    sendCountsSoon();
    // Findings are shown with fresh positions whenever the panel redraws, so keep their ids, not copies.
    lastAnswer = reply.kind === "findings" ? { kind: "findings", ids: reply.findings.map((finding) => finding.id) } : reply;
    lastAnswer = { ...lastAnswer, category, feedback: null };
    renderPanel();
}

// "Isso ajudou?" under each answer: one tap, counted with the kind of answer it was about.
function feedbackRow(reply) {
    if (reply.feedback) return h("p", { className: "bit-feedback muted", textContent: "Obrigado! Isso ajuda o Bit a melhorar." });
    const choose = (helped) => {
        reply.feedback = helped ? "yes" : "no";
        countFeedback(localStorage, reply.category, helped);
        sendCountsSoon();
        renderPanel();
    };
    return h("div", { className: "bit-feedback" },
        h("span", { className: "muted", textContent: "Isso ajudou?" }),
        h("button", { className: "button is-ghost is-small", type: "button", textContent: "Ajudou", onclick: () => choose(true) }),
        h("button", { className: "button is-ghost is-small", type: "button", textContent: "Não ajudou", onclick: () => choose(false) }));
}

let countsTimer = 0;
function sendCountsSoon(delay = 5000) {
    clearTimeout(countsTimer);
    countsTimer = setTimeout(() => {
        if (navigator.onLine === false) return;
        sendCounts({ doc, setDoc, increment }, db, localStorage).catch(() => {}); // they wait for the next time
    }, delay);
}

// Opens a file at a line, so the student sees what Bit is talking about.
function goTo(file, line) {
    if (!project || !has(project, file)) return;
    if (activePath !== file) openFile(file);
    if (line && project.entries[file].type === "file") {
        const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
        view.dispatch({ selection: { anchor: target.from, head: target.to }, scrollIntoView: true });
        view.focus();
    }
    if (matchMedia("(max-width: 899px)").matches) {
        showPane("code");
        openPanel(false);
    }
}

// Applies one fix the student chose, as a single edit they can undo. The fix shown may be older than
// the code, so the project is checked again first: the same fix, worked out on the current text, is
// applied; if the problem is gone (say, the student already added the <link>), nothing changes.
function applyFix(findingId, label) {
    refreshChecks();
    const fix = findings.find((finding) => finding.id === findingId)?.fixes.find((option) => option.label === label);
    if (!fix || project.entries[fix.path]?.type !== "file") {
        renderPanel();
        return toast("Parece que isso já foi resolvido.", "info");
    }
    if (activePath !== fix.path) openFile(fix.path);
    view.dispatch({
        changes: { from: fix.from, to: fix.to, insert: fix.insert },
        selection: { anchor: fix.from + fix.insert.length },
        scrollIntoView: true,
        userEvent: "input.fix"
    });
    renderPreview();
    refreshChecks();
    speak(`Pronto! Mudei em ${nameOf(fix.path)}. Se não gostar, toque em Desfazer.`);
}

bit.root.addEventListener("click", () => openPanel());
$("bit-open").addEventListener("click", () => openPanel());
$("bit-close").addEventListener("click", () => openPanel(false));
$("bit-ask").addEventListener("submit", (event) => {
    event.preventDefault();
    const question = $("bit-question").value.trim();
    if (question) askBit(question);
});

// ---------- small helpers ----------

function icon(d) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
}

function fileIcon(path, folder, open = false) {
    const kind = folder ? "folder" : { html: "html", css: "css", py: "python" }[extensionOf(path)] ?? "image";
    const shapes = {
        folder: open ? "M3 7h6l2 2h10l-2 10H3z" : "M3 6h6l2 2h10v11H3z",
        html: "M8 8l-4 4 4 4M16 8l4 4-4 4",
        css: "M8 4c-2 0-2 2-2 4s-2 4-2 4 2 2 2 4 0 4 2 4M16 4c2 0 2 2 2 4s2 4 2 4-2 2-2 4 0 4-2 4",
        image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5",
        python: "M12 3c-4 0-4 2-4 3v2h4v1H6c-2 0-3 1-3 4s1 4 3 4h1v-3c0-1.5 1-2.5 2.5-2.5h5c1.5 0 2.5-1 2.5-2.5V6c0-1-1-3-5-3zM12 21c4 0 4-2 4-3v-2h-4v-1h6c2 0 3-1 3-4s-1-4-3-4h-1v3c0 1.5-1 2.5-2.5 2.5h-5C8 12.5 7 13.5 7 15v3c0 1 1 3 5 3z"
    };
    const svg = icon(shapes[kind]);
    svg.classList.add("file-icon", `is-${kind}`);
    return svg;
}

// ---------- start ----------

$("new-project").addEventListener("click", createProject);
$("to-projects").addEventListener("click", showProjects);
// With a site open, the back arrow returns to the list of sites; from there it goes to the dashboard.
$("back").addEventListener("click", (event) => {
    if (!project) return;
    event.preventDefault();
    showProjects();
});
$("download").addEventListener("click", download);
$("save-retry").addEventListener("click", () => {
    if (flushSave()) toast("Pronto, tudo salvo!", "success");
    else showSaveProblem();
});
$("save-download").addEventListener("click", download);
$("add-file").addEventListener("click", newFile);
$("add-folder").addEventListener("click", newFolder);
$("add-image").addEventListener("click", newImage);
$("reload").addEventListener("click", () => { previewHash = ""; renderPreview(); });
$("run").addEventListener("click", runProgram);
$("stop").addEventListener("click", stopProgram);
$("clear-console").addEventListener("click", () => { if (!running) clearConsole(); });
ui.pageSelect.addEventListener("change", () => {
    previewPage = ui.pageSelect.value;
    previewHash = "";
    renderPreview();
    rememberOpen();
});
for (const tab of document.querySelectorAll(".pane-tabs [data-pane]")) tab.addEventListener("click", () => showPane(tab.dataset.pane));
$("project-name").addEventListener("click", async () => {
    const field = textField("Nome do site", project.name);
    const name = await ask({ title: "Renomear site", body: [field.element], confirm: "Salvar", read: () => field.input.value.trim().slice(0, 40) || null });
    if (!name) return;
    setName(project, name);
    $("project-name").textContent = project.name;
    changed({ tree: false });
});

document.body.classList.remove("is-loading");
const fromHash = location.hash.slice(1);
if (fromHash && listProjects(localStorage, uid).some((item) => item.id === fromHash)) openProject(fromHash);
else showProjects();
syncNow({ everything: true });
sendCountsSoon(0);
