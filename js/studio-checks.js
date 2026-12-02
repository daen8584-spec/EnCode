// Everything Bit checks in a project: links between files (studio-links.js), CSS and HTML read by
// the editor's parsers, the browser's own list of what CSS it recognizes, and the last Python run.
// Each finding says what was found, in which file and line, and offers fixes the student may apply.
import { ensureSyntaxTree, EditorState, css, html } from "./codemirror.js";
import { brokenLinks, unstyledPages } from "./studio-links.js";
import { extensionOf, nameOf } from "./studio-project.js";

// Common properties, to suggest one when a property name is misspelled.
const PROPERTIES = [
    "color", "background", "background-color", "background-image", "font-size", "font-family", "font-weight",
    "font-style", "text-align", "text-decoration", "text-transform", "line-height", "letter-spacing", "margin",
    "margin-top", "margin-bottom", "margin-left", "margin-right", "padding", "padding-top", "padding-bottom",
    "padding-left", "padding-right", "border", "border-color", "border-width", "border-style", "border-radius",
    "width", "height", "max-width", "min-height", "display", "gap", "justify-content", "align-items",
    "flex-direction", "flex-wrap", "position", "top", "left", "right", "bottom", "opacity", "box-shadow",
    "cursor", "list-style", "overflow", "transform", "transition", "z-index", "grid-template-columns"
];

// Portuguese color names students try first, with the CSS name to suggest.
const COLORS = {
    vermelho: "red", azul: "blue", verde: "green", amarelo: "yellow", preto: "black", branco: "white",
    laranja: "orange", cinza: "gray", roxo: "purple", rosa: "pink", marrom: "brown", dourado: "gold"
};

// Elements that never have a closing tag, and those whose closing tag HTML lets you leave out.
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const OPTIONAL_CLOSE = new Set(["html", "head", "body", "p", "li", "dt", "dd", "option", "tr", "td", "th", "thead", "tbody", "tfoot", "colgroup", "caption", "rt", "rp", "optgroup"]);

function distance(a, b) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const current = row[j];
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
            previous = current;
        }
    }
    return row[b.length];
}

const closest = (word, options) => {
    const [best] = options.map((option) => [option, distance(word, option)]).sort((a, b) => a[1] - b[1]);
    return best && best[1] <= 2 ? best[0] : null;
};

function parse(text, language) {
    const state = EditorState.create({ doc: text, extensions: [language()] });
    return { state, tree: ensureSyntaxTree(state, text.length, 400) };
}

const lineOf = (state, offset) => state.doc.lineAt(Math.min(offset, state.doc.length)).number;

function cssFindings(file, text, supports) {
    const { state, tree } = parse(text, css);
    const found = [];
    let syntax = false;
    tree?.iterate({
        enter(node) {
            if (node.type.isError && !syntax) {
                syntax = true;
                found.push({
                    id: `css-syntax:${file}`, kind: "syntax", topic: "style", file, line: lineOf(state, node.from),
                    text: "Algo está faltando perto daqui. Confira se cada propriedade tem dois pontos (:) e termina com ponto e vírgula (;), e se cada chave { tem a sua }.",
                    fixes: []
                });
            }
            if (node.name !== "Declaration") return;
            const nameNode = node.node.getChild("PropertyName");
            if (!nameNode) return;
            const property = text.slice(nameNode.from, nameNode.to);
            const declaration = text.slice(node.from, node.to);
            const value = declaration.slice(declaration.indexOf(":") + 1).replace(/!important\s*$/i, "").trim();
            if (!value || property.startsWith("--") || /var\(/i.test(value) || supports(property, value)) return;
            const line = lineOf(state, node.from);
            const id = `css:${file}:${property}:${value}`;
            if (!supports(property, "inherit")) {
                const suggestion = closest(property.toLowerCase(), PROPERTIES);
                found.push({
                    id, kind: "css", topic: "style", file, line,
                    text: `O navegador não reconhece a propriedade "${property}".${suggestion ? ` Você quis dizer ${suggestion}?` : ""}`,
                    fixes: suggestion ? [{ label: `Trocar por ${suggestion}`, path: file, from: nameNode.from, to: nameNode.to, insert: suggestion }] : []
                });
                return;
            }
            // The property exists, so the browser does not recognize this value for it.
            const valueFrom = node.from + declaration.indexOf(value, declaration.indexOf(":") + 1);
            const english = COLORS[value.toLowerCase()];
            const withPx = /^-?\d+(\.\d+)?$/.test(value) && Number(value) !== 0 && supports(property, `${value}px`) ? `${value}px` : null;
            const insert = english && supports(property, english) ? english : withPx;
            found.push({
                id, kind: "css", topic: "style", file, line,
                text: `O navegador não reconhece "${property}: ${value}".${english ? ` Em CSS, as cores têm nome em inglês: ${english}.` : withPx ? " Números de tamanho precisam de uma unidade, como px." : ""}`,
                fixes: insert ? [{ label: `Usar ${insert}`, path: file, from: valueFrom, to: valueFrom + value.length, insert }] : []
            });
        }
    });
    return found;
}

function htmlFindings(file, text) {
    const { state, tree } = parse(text, html);
    const found = [];
    let syntax = false;
    tree?.iterate({
        enter(node) {
            if (node.type.isError && !syntax) {
                syntax = true;
                found.push({
                    id: `html-syntax:${file}`, kind: "syntax", topic: "html", file, line: lineOf(state, node.from),
                    text: "Algo não foi fechado perto daqui. Confira se as aspas (\") de cada atributo abrem e fecham, e se cada <!-- tem o seu -->.",
                    fixes: []
                });
            }
            if (node.name !== "Element") return;
            const open = node.node.getChild("OpenTag")?.getChild("TagName");
            if (!open) return;
            const name = text.slice(open.from, open.to).toLowerCase();
            const closeTag = node.node.getChild("CloseTag")?.getChild("TagName");
            if (closeTag) {
                const closeName = text.slice(closeTag.from, closeTag.to);
                if (closeName.toLowerCase() !== name) {
                    found.push({
                        id: `tag:${file}:${name}:${closeName}`, kind: "tag", topic: "html", file, line: lineOf(state, closeTag.from),
                        text: `A tag <${name}> (linha ${lineOf(state, open.from)}) é fechada com </${closeName}>. Elas precisam ter o mesmo nome.`,
                        fixes: [{ label: `Trocar por </${name}>`, path: file, from: closeTag.from, to: closeTag.to, insert: name }]
                    });
                }
            } else if (!VOID.has(name) && !OPTIONAL_CLOSE.has(name) && !node.node.getChild("SelfClosingEndTag")) {
                found.push({
                    id: `open:${file}:${name}`, kind: "tag", topic: "html", file, line: lineOf(state, open.from),
                    text: `A tag <${name}> foi aberta aqui, mas não foi fechada. Falta um </${name}> no lugar onde ela termina.`,
                    fixes: []
                });
            }
        }
    });
    // An unclosed or mismatched tag also confuses the parser further on; the tag message explains it better.
    return found.some((finding) => finding.kind === "tag") ? found.filter((finding) => finding.kind !== "syntax") : found;
}

// The last Python run, if it ended with an error. `stale` once the code changed after that run.
function pythonFinding(run, project) {
    if (!run?.error) return [];
    const file = run.location?.file && project.entries[run.location.file] ? run.location.file : run.entry;
    if (!file || !project.entries[file]) return [];
    const lines = project.entries[file].text.split("\n").length;
    return [{
        id: `python:${file}`, kind: "python", topic: "python", file,
        line: run.location ? Math.min(run.location.line, lines) : null,
        text: run.stale
            ? `Na última vez que ${nameOf(run.entry)} rodou: ${run.error} Você mudou o código depois disso. Execute de novo para conferir.`
            : run.error,
        stale: Boolean(run.stale),
        fixes: []
    }];
}

const ORDER = { python: 0, syntax: 1, tag: 2, "broken-link": 3, css: 4, "unstyled-page": 5 };

// Everything Bit found, most important first. `supports` is CSS.supports in the browser.
export function checkProject(project, { supports = (property, value) => CSS.supports(property, value), pythonRun = null } = {}) {
    const found = [...pythonFinding(pythonRun, project), ...brokenLinks(project), ...unstyledPages(project)];
    for (const [file, entry] of Object.entries(project.entries)) {
        if (entry.type !== "file") continue;
        if (extensionOf(file) === "css") found.push(...cssFindings(file, entry.text, supports));
        if (extensionOf(file) === "html") found.push(...htmlFindings(file, entry.text));
    }
    // Ids name what was found, not where, so they survive edits elsewhere; repeats are numbered.
    const seen = new Map();
    return found
        .map((finding) => {
            const count = (seen.get(finding.id) ?? 0) + 1;
            seen.set(finding.id, count);
            return count > 1 ? { ...finding, id: `${finding.id}#${count}` } : finding;
        })
        .map((finding) => ({ ...finding, fixes: finding.fixes.map((fix) => ({ ...fix, original: project.entries[fix.path].text.slice(fix.from, fix.to) })) }))
        .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
}

// Suggestions are offers, not problems: they do not count toward the number on Bit.
export const isProblem = (finding) => finding.kind !== "unstyled-page" && !finding.stale;
