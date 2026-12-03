// An Estúdio Web project: a small website or Python program made of folders, HTML, CSS and Python
// files, and images.
// No DOM here, so the tests run it in Node.
//
// project = { id, name, created, updated, version, entries, sync }
// entries maps a path ("index.html", "css/style.css") to one of
//   { type: "folder" }
//   { type: "file", text }                 .html, .css and .py files
//   { type: "image", asset }               an image from the bundled set, by its site path
//   { type: "image", data }                an image the student brought from their device, as a data: URL
// Folders are listed on their own, so an empty folder is kept.

export const MAX_PROJECT_BYTES = 200_000;
export const MAX_ENTRIES = 120;

export class ProjectError extends Error {}

const EXTENSIONS = { html: "file", css: "file", py: "file", png: "image", webp: "image", jpg: "image", jpeg: "image", gif: "image" };
// The kinds of image a student can bring in, by the type at the start of their data: URL.
const IMAGE_TYPES = { png: ["png"], jpeg: ["jpg", "jpeg"], webp: ["webp"], gif: ["gif"] };
const DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const PART = /^[a-z0-9][a-z0-9._-]{0,39}$/;

export const extensionOf = (path) => path.match(/\.([a-z0-9]+)$/)?.[1] ?? "";
export const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const join = (folder, name) => folder ? `${folder}/${name}` : name;

// Turns what a student typed into a name that works in a URL: "Sobre Mim.HTML" -> "sobre-mim.html".
export function cleanName(typed) {
    return typed.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().trim()
        .replace(/\s+/g, "-")
        .replace(/[^a-z0-9._-]/g, "")
        .replace(/-{2,}/g, "-")
        .replace(/^[._-]+/, "")
        .slice(0, 40);
}

function checkName(name, kind) {
    if (!PART.test(name)) throw new ProjectError("Use só letras sem acento, números, - e _ no nome.");
    if (kind === "folder" && name.includes(".")) throw new ProjectError("Nomes de pasta não levam ponto.");
    if (kind === "file" && EXTENSIONS[extensionOf(name)] !== "file") throw new ProjectError("O arquivo precisa terminar em .html, .css ou .py.");
}

export function newProject(name, { id = crypto.randomUUID(), now = Date.now() } = {}) {
    return { id, name: name.trim().slice(0, 40) || "Meu site", created: now, updated: now, entries: {} };
}

export const has = (project, path) => Object.hasOwn(project.entries, path);
export const isFolder = (project, path) => path === "" || project.entries[path]?.type === "folder";

// Every change raises `version` by one; sync compares versions, which never collide the way two
// changes in the same millisecond could.
const touch = (project) => {
    project.updated = Date.now();
    project.version = (project.version ?? 0) + 1;
    return project;
};

function checkFree(project, path) {
    if (has(project, path)) throw new ProjectError(`Já existe "${nameOf(path)}" aqui.`);
    if (Object.keys(project.entries).length >= MAX_ENTRIES) throw new ProjectError("Este projeto já tem arquivos demais.");
}

function ensureFolders(project, folder) {
    const parts = folder ? folder.split("/") : [];
    parts.forEach((_, i) => {
        const path = parts.slice(0, i + 1).join("/");
        if (!has(project, path)) project.entries[path] = { type: "folder" };
        else if (!isFolder(project, path)) throw new ProjectError(`"${path}" é um arquivo, não uma pasta.`);
    });
}

export function addFolder(project, folder, name) {
    checkName(name, "folder");
    const path = join(folder, name);
    checkFree(project, path);
    ensureFolders(project, path);
    touch(project);
    return path;
}

export function addFile(project, folder, name, text = "") {
    checkName(name, "file");
    const path = join(folder, name);
    checkFree(project, path);
    ensureFolders(project, folder);
    putSized(project, path, { type: "file", text });
    touch(project);
    return path;
}

// Adds an entry only if the project still fits afterwards.
function putSized(project, path, entry) {
    project.entries[path] = entry;
    try {
        checkSize(project);
    } catch (error) {
        delete project.entries[path];
        throw error;
    }
}

// `name` in `folder`, or name-2, name-3... when that is taken, for files brought from the device.
export function freeName(project, folder, name) {
    const dot = name.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let candidate = name;
    for (let n = 2; has(project, join(folder, candidate)); n++) candidate = `${stem.slice(0, 36)}-${n}${extension}`;
    return candidate;
}

// An image from the student's device, already made small enough by the page (see estudio.js).
export function addOwnImage(project, folder, name, data) {
    const type = DATA_URL.exec(data)?.[1];
    if (!type) throw new ProjectError("Esse arquivo não é uma imagem que o Estúdio aceita.");
    const file = IMAGE_TYPES[type].includes(extensionOf(name)) ? name : `${name.replace(/\.[a-z0-9]*$/, "")}.${IMAGE_TYPES[type][0]}`;
    if (!PART.test(file)) throw new ProjectError("Use só letras sem acento, números, - e _ no nome.");
    const path = join(folder, file);
    checkFree(project, path);
    ensureFolders(project, folder);
    putSized(project, path, { type: "image", data });
    touch(project);
    return path;
}

// What an image entry shows: its own data, or the bundled file on this site.
export const imageSource = (entry, origin) => entry.data ?? `${origin}/${entry.asset}`;

// Room left in the project, in the bytes `sizeOf` counts.
export const bytesLeft = (project) => MAX_PROJECT_BYTES - sizeOf(project);

// A picture from the bundled set; the name keeps the picture's own extension.
export function addImage(project, folder, name, asset) {
    const extension = extensionOf(asset);
    const file = extensionOf(name) === extension ? name : `${name.replace(/\.[a-z0-9]*$/, "")}.${extension}`;
    if (!PART.test(file)) throw new ProjectError("Use só letras sem acento, números, - e _ no nome.");
    const path = join(folder, file);
    checkFree(project, path);
    ensureFolders(project, folder);
    project.entries[path] = { type: "image", asset };
    touch(project);
    return path;
}

export function setName(project, name) {
    project.name = name.trim().slice(0, 40) || project.name;
    return touch(project);
}

export function setText(project, path, text) {
    const entry = project.entries[path];
    if (entry?.type !== "file") throw new ProjectError(`"${path}" não é um arquivo de texto.`);
    entry.text = text;
    return touch(project); // typing is never refused; the editor warns when the project gets too big
}

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);

// Moves a file or folder into `folder` ("" is the project's top level), with a new name if given.
// A folder takes everything inside it along. Returns the new path.
export function moveTo(project, path, folder, name = nameOf(path)) {
    const entry = project.entries[path];
    if (!entry) throw new ProjectError(`"${path}" não existe.`);
    if (!isFolder(project, folder)) throw new ProjectError(`A pasta "${folder}" não existe.`);
    if (entry.type === "folder" && inside(folder, path)) throw new ProjectError("Uma pasta não pode entrar nela mesma.");
    if (entry.type === "image") {
        if (extensionOf(name) !== extensionOf(path)) name = `${name.replace(/\.[a-z0-9]*$/, "")}.${extensionOf(path)}`;
        if (!PART.test(name)) throw new ProjectError("Use só letras sem acento, números, - e _ no nome.");
    } else checkName(name, entry.type);
    const target = join(folder, name);
    if (target === path) return path;
    if (has(project, target)) throw new ProjectError(`Já existe "${name}" em ${folder ? `${folder}/` : "Arquivos"}.`);
    project.entries = Object.fromEntries(Object.entries(project.entries).map(([key, value]) =>
        [inside(key, path) ? target + key.slice(path.length) : key, value]));
    touch(project);
    return target;
}

export const rename = (project, path, name) => moveTo(project, path, folderOf(path), name);

// Every folder `path` could move into: all of them, except itself and the folders inside it.
export const foldersFor = (project, path) => ["", ...Object.keys(project.entries)
    .filter((key) => isFolder(project, key) && !inside(key, path))
    .sort()];

export function remove(project, path) {
    if (!has(project, path)) return project;
    for (const key of Object.keys(project.entries)) if (inside(key, path)) delete project.entries[key];
    return touch(project);
}

// The direct children of a folder: folders first, then files, each in name order.
export function childrenOf(project, folder = "") {
    return Object.keys(project.entries)
        .filter((path) => folderOf(path) === folder)
        .sort((a, b) => (isFolder(project, b) - isFolder(project, a)) || a.localeCompare(b));
}

export const pagesOf = (project) => Object.keys(project.entries).filter((path) => extensionOf(path) === "html").sort();

// Every Python file's source by path, for running one of them with its imports.
export const pythonFilesOf = (project) => Object.fromEntries(Object.entries(project.entries)
    .filter(([path, entry]) => entry.type === "file" && extensionOf(path) === "py")
    .map(([path, entry]) => [path, entry.text]));

export function sizeOf(project) {
    return new TextEncoder().encode(JSON.stringify(project.entries)).length;
}

function checkSize(project) {
    if (sizeOf(project) > MAX_PROJECT_BYTES) throw new ProjectError("Este projeto ficou grande demais para salvar.");
}

const safeDecode = (text) => {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
};

// Resolves a link written in `from` ("pages/sobre.html") the way a browser would: "../css/style.css"
// becomes "css/style.css". Returns null for links that leave the project or point elsewhere
// (http:, data:, mailto:, //host). `hash` keeps any #part so pages can jump to it.
export function resolve(from, href) {
    const link = href.trim();
    if (!link || /^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith("//")) return null;
    const hash = link.includes("#") ? link.slice(link.indexOf("#")) : "";
    const target = link.replace(/[?#].*$/, "");
    if (!target) return { path: from, hash };
    const parts = target.startsWith("/") ? [] : folderOf(from).split("/").filter(Boolean);
    for (const part of target.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") {
            if (!parts.length) return null;
            parts.pop();
        } else parts.push(safeDecode(part));
    }
    const path = parts.join("/");
    return path ? { path, hash } : null;
}

// Starting points for a new project.
export const TEMPLATES = {
    blank: {
        label: "Em branco",
        build(project) {
            addFile(project, "", "index.html", `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="utf-8">
    <title>${escape(project.name)}</title>
</head>
<body>
    <h1>Olá!</h1>
</body>
</html>
`);
        }
    },
    site: {
        label: "Site com duas páginas",
        build(project) {
            addFolder(project, "", "css");
            addFolder(project, "", "imagens");
            addFolder(project, "", "paginas");
            addImage(project, "imagens", "bit.webp", "assets/mascot.webp");
            addFile(project, "css", "style.css", `body {
    font-family: sans-serif;
    background-color: #eef4ff;
    color: #1d2b4f;
    margin: 0;
    padding: 24px;
}

h1 {
    color: #2f6fe4;
}

img {
    width: 160px;
}

nav a {
    margin-right: 12px;
}
`);
            addFile(project, "", "index.html", `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="utf-8">
    <title>${escape(project.name)}</title>
    <link rel="stylesheet" href="css/style.css">
</head>
<body>
    <nav>
        <a href="index.html">Início</a>
        <a href="paginas/sobre.html">Sobre mim</a>
    </nav>
    <h1>${escape(project.name)}</h1>
    <img src="imagens/bit.webp" alt="O Bit">
    <p>Bem-vindo ao meu site!</p>
</body>
</html>
`);
            addFile(project, "paginas", "sobre.html", `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="utf-8">
    <title>Sobre mim</title>
    <link rel="stylesheet" href="../css/style.css">
</head>
<body>
    <nav>
        <a href="../index.html">Início</a>
        <a href="sobre.html">Sobre mim</a>
    </nav>
    <h1>Sobre mim</h1>
    <p>Escreva aqui sobre você.</p>
</body>
</html>
`);
        }
    },
    python: {
        label: "Projeto Python",
        build(project) {
            addFile(project, "", "jogo.py", `def saudacao(nome):
    return "Olá, " + nome + "! Bem-vindo ao jogo."
`);
            addFile(project, "", "main.py", `import jogo

nome = input("Qual é o seu nome? ")
print(jogo.saudacao(nome))
`);
        }
    }
};

function escape(text) {
    return text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

export function fromTemplate(name, template, options) {
    const project = newProject(name, options);
    (TEMPLATES[template] ?? TEMPLATES.blank).build(project);
    return project;
}
