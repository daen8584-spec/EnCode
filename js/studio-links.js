// Bit's checks on the links between a project's files: a page that points at a stylesheet, image or
// page that is not where it says, and a page that uses no stylesheet while the project has one.
// No DOM here (pages are read with the editor's parser), so the tests run it in Node.
import { EditorState, ensureSyntaxTree, html } from "./codemirror.js";
import { extensionOf, folderOf, nameOf, resolve } from "./studio-project.js";

// A finding is what Bit tells the student: { id, kind, topic, file, line, text, fixes }.
// Each fix is one edit the student can choose to apply: { label, path, from, to, insert }.

const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;

// The path to `target` as written in `file`: from "paginas/sobre.html" to "css/style.css" is "../css/style.css".
export function relativePath(file, target) {
    const from = folderOf(file).split("/").filter(Boolean);
    const to = target.split("/");
    let shared = 0;
    while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
    return [...Array(from.length - shared).fill(".."), ...to.slice(shared)].join("/");
}

// The tags whose links point at other files, and the attribute that holds the link.
const LINKING = { link: ["href"], a: ["href"], img: ["src"], source: ["src"], script: ["src"], iframe: ["src"] };
const CSS_URL = /url\(\s*(["']?)([^"')]+)\1\s*\)|@import\s+(["'])([^"']+)\3/g;

// Reads a page with the editor's HTML parser, so commented-out code and attributes such as data-src
// never count as links. Returns its links, whether it has a <style> element, and where </head> is.
function readPage(file, text) {
    const state = EditorState.create({ doc: text, extensions: [html()] });
    const tree = ensureSyntaxTree(state, text.length, 400);
    const page = { links: [], hasStyle: false, headEnd: -1 };
    tree?.iterate({
        enter(node) {
            if (node.name === "CloseTag") {
                const name = node.node.getChild("TagName");
                if (name && text.slice(name.from, name.to).toLowerCase() === "head" && page.headEnd < 0) page.headEnd = node.from;
                return;
            }
            if (node.name !== "OpenTag" && node.name !== "SelfClosingTag") return;
            const nameNode = node.node.getChild("TagName");
            const tag = nameNode ? text.slice(nameNode.from, nameNode.to).toLowerCase() : "";
            if (tag === "style") page.hasStyle = true;
            if (!LINKING[tag]) return;
            const attributes = {};
            for (const attribute of node.node.getChildren("Attribute")) {
                const name = attribute.getChild("AttributeName");
                const value = attribute.getChild("AttributeValue") ?? attribute.getChild("UnquotedAttributeValue");
                if (!name || !value) continue;
                const quoted = value.name === "AttributeValue" && /^["']/.test(text[value.from]);
                const from = quoted ? value.from + 1 : value.from;
                const to = quoted && value.to - value.from > 1 && text[value.to - 1] === text[value.from] ? value.to - 1 : value.to;
                attributes[text.slice(name.from, name.to).toLowerCase()] = { value: text.slice(from, to), from, to };
            }
            for (const name of LINKING[tag]) {
                const attribute = attributes[name];
                if (!attribute) continue;
                page.links.push({
                    file, tag, rel: (attributes.rel?.value ?? "").toLowerCase(), href: attribute.value,
                    from: attribute.from, to: attribute.to, line: state.doc.lineAt(attribute.from).number
                });
            }
        }
    });
    return page;
}

// CSS comments are blanked out (keeping every offset), so a commented-out url() is not a link.
const withoutComments = (css) => css.replace(/\/\*[\s\S]*?(\*\/|$)/g, (comment) => comment.replace(/[^\n]/g, " "));

// Every link one file makes to another: { file, tag, rel, href, from, to, line }, where from..to
// is the link's text inside the quotes.
export function references(project) {
    const found = [];
    for (const [file, entry] of Object.entries(project.entries)) {
        if (entry.type !== "file") continue;
        if (extensionOf(file) === "html") found.push(...readPage(file, entry.text).links);
        else if (extensionOf(file) === "css") {
            for (const match of withoutComments(entry.text).matchAll(CSS_URL)) {
                const value = match[2] ?? match[4];
                const from = match.index + match[0].indexOf(value);
                found.push({ file, tag: match[4] ? "import" : "url", rel: "", href: value, from, to: from + value.length, line: lineAt(entry.text, from) });
            }
        }
    }
    return found;
}

const isStylesheet = (ref) => (ref.tag === "link" && /\bstylesheet\b/.test(ref.rel) && !/\balternate\b/.test(ref.rel)) || ref.tag === "import";
const TOPICS = { img: "image", source: "image", url: "image", a: "page", iframe: "page", script: "page" };
const topicOf = (ref) => isStylesheet(ref) ? "style" : TOPICS[ref.tag] ?? "page";
const WHAT = { style: "o arquivo de estilo", image: "a imagem", page: "a página" };
const where = (folder) => folder ? `na pasta ${folder}/` : "fora das pastas";

// Links to files that are not where the link says. When a file with that name is elsewhere in the
// project, the fix points the link at it, written relative to the file that has the link.
export function brokenLinks(project) {
    return references(project).flatMap((ref) => {
        if (!ref.href.trim() || ref.href.startsWith("#")) return [];
        const target = resolve(ref.file, ref.href);
        if (!target || project.entries[target.path]) return [];
        const topic = topicOf(ref);
        const candidates = Object.keys(project.entries)
            .filter((path) => nameOf(path) === nameOf(target.path) && project.entries[path].type !== "folder")
            .sort();
        // Only the path changes: anything after it (?tema=azul#bio) stays as the student wrote it.
        const pathEnd = ref.href.search(/[?#]/);
        const fix = (path) => ({
            label: candidates.length === 1 ? "Corrigir caminho" : `Usar ${path}`,
            path: ref.file, from: ref.from, to: ref.from + (pathEnd < 0 ? ref.href.length : pathEnd), insert: relativePath(ref.file, path)
        });
        const found = candidates.length === 1 ? ` Ele está em ${candidates[0]}.`
            : candidates.length > 1 ? ` Há mais de um arquivo com esse nome: ${candidates.join(", ")}. Qual deles você quer usar?`
            : "";
        return [{
            id: `link:${ref.file}:${ref.tag}:${ref.href}`,
            kind: "broken-link",
            topic,
            file: ref.file,
            line: ref.line,
            text: `O link procura ${WHAT[topic]} "${ref.href}", mas não existe "${nameOf(target.path)}" ${where(folderOf(target.path))}.${found}`,
            fixes: candidates.map(fix)
        }];
    });
}

// A page with no stylesheet and no <style> while the project has CSS: a suggestion, since a page
// may use inline styles or no styles at all.
export function unstyledPages(project) {
    const sheets = Object.keys(project.entries).filter((path) => extensionOf(path) === "css").sort();
    if (!sheets.length) return [];
    return Object.entries(project.entries).flatMap(([file, entry]) => {
        if (extensionOf(file) !== "html") return [];
        const page = readPage(file, entry.text);
        if (page.hasStyle || page.links.some(isStylesheet)) return [];
        const head = page.headEnd;
        const indent = head < 0 ? "" : entry.text.slice(entry.text.lastIndexOf("\n", head - 1) + 1, head).match(/^\s*/)[0];
        const fix = (sheet) => ({
            label: sheets.length === 1 ? "Ligar" : `Ligar ${sheet}`,
            path: file, from: head, to: head,
            insert: `    <link rel="stylesheet" href="${relativePath(file, sheet)}">\n${indent}`
        });
        return [{
            id: `unstyled:${file}`,
            kind: "unstyled-page",
            topic: "style",
            file,
            line: head < 0 ? 1 : lineAt(entry.text, head),
            text: sheets.length === 1
                ? `Esta página não usa nenhum CSS. Quer ligar ${sheets[0]} a esta página?`
                : `Esta página não usa nenhum CSS. Quer ligar um destes arquivos: ${sheets.join(", ")}?`,
            fixes: head < 0 ? [] : sheets.map(fix)
        }];
    });
}
