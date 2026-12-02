// Bit's checks on the links between a project's files: a page that points at a stylesheet, image or
// page that is not where it says, and a page that uses no stylesheet while the project has one.
// No DOM here, so the tests run it in Node.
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

const TAG = /<(link|a|img|source|script|iframe)\b([^>]*)>/gi;
const ATTRIBUTE = /\b(href|src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const REL = /\brel\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const CSS_URL = /url\(\s*(["']?)([^"')]+)\1\s*\)|@import\s+(["'])([^"']+)\3/g;

// Every link one file makes to another: { file, tag, rel, href, from, to, line }, where from..to
// is the link's text inside the quotes.
export function references(project) {
    const found = [];
    for (const [file, entry] of Object.entries(project.entries)) {
        if (entry.type !== "file") continue;
        const text = entry.text;
        if (extensionOf(file) === "html") {
            for (const tag of text.matchAll(TAG)) {
                const attributes = tag[2];
                const rel = attributes.match(REL);
                for (const attribute of attributes.matchAll(ATTRIBUTE)) {
                    const value = attribute[3] ?? attribute[4] ?? attribute[5];
                    const from = tag.index + 1 + tag[1].length + attribute.index + attribute[0].length - value.length - (attribute[5] ? 0 : 1);
                    found.push({
                        file, tag: tag[1].toLowerCase(), rel: (rel?.[2] ?? rel?.[3] ?? rel?.[4] ?? "").toLowerCase(),
                        href: value, from, to: from + value.length, line: lineAt(text, from)
                    });
                }
            }
        } else if (extensionOf(file) === "css") {
            for (const match of text.matchAll(CSS_URL)) {
                const value = match[2] ?? match[4];
                const from = match.index + match[0].indexOf(value);
                found.push({ file, tag: match[4] ? "import" : "url", rel: "", href: value, from, to: from + value.length, line: lineAt(text, from) });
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
        const fix = (path) => ({
            label: candidates.length === 1 ? "Corrigir caminho" : `Usar ${path}`,
            path: ref.file, from: ref.from, to: ref.to, insert: relativePath(ref.file, path) + target.hash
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
    const linked = new Set(references(project).filter(isStylesheet).map((ref) => ref.file));
    return Object.entries(project.entries).flatMap(([file, entry]) => {
        if (extensionOf(file) !== "html" || linked.has(file) || /<style[\s>]/i.test(entry.text)) return [];
        const head = entry.text.search(/<\/head>/i);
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
