// Skulpt is served from this site, so lessons do not depend on a CDN or run code we have not checked in.
const SKULPT_URL = new URL("../vendor/skulpt-1.2.0/", import.meta.url).href;
const TIME_LIMIT_MS = 5000;

// Phones and some keyboards replace typed symbols with typographic ones.
const SYMBOLS = {
    "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201c": "\"", "\u201d": "\"", "\u201e": "\"",
    "\u2013": "-", "\u2212": "-", "\u2014": "--", "\u2015": "--", "\u2026": "...", "\u00a0": " ",
    "\u2192": "->", "\u21d2": "=>", "\u2190": "<-", "\u21d0": "<=", "\u21d4": "<=>",
    "\u2265": ">=", "\u2267": ">=", "\u2264": "<=", "\u2266": "<=", "\u2260": "!=",
    "\u226b": ">>", "\u226a": "<<", "\u00bb": ">>", "\u00ab": "<<", "\u00d7": "*", "\u00f7": "/",
    "\uff1c": "<", "\uff1e": ">", "\uff1d": "=", "\uff0b": "+", "\uff0d": "-", "\uff0a": "*", "\uff0f": "/"
};
const SYMBOL_PATTERN = new RegExp(`[${Object.keys(SYMBOLS).join("")}]`, "g");

export const normalizeCode = (code) => code.replace(SYMBOL_PATTERN, (char) => SYMBOLS[char]);

const BUILTINS = new Set(["print", "input", "range", "int", "str", "float", "len", "type", "list", "dict",
    "set", "tuple", "sum", "max", "min", "abs", "round", "sorted", "reversed", "enumerate", "zip"]);

const ERROR_HINTS = [
    [/TimeLimitError/, () => "Seu código demorou demais. Verifique se existe um laço infinito."],
    [/unterminated string|EOL while scanning|EOF in multi-line string/, () => "Aspas não fechadas. Cada texto precisa abrir e fechar aspas."],
    [/IndentationError|expected an indented block/, () => "Falta indentação. Use 4 espaços no início das linhas dentro do if, for ou def."],
    [/expected ':'/, () => "Falta dois pontos (:) no final da linha do if, for ou def."],
    [/ZeroDivisionError/, () => "Não é possível dividir por zero."],
    [/can only concatenate str/, () => "Não é possível juntar texto com número. Use str() para converter o número."],
    [/name '(\w+)' is not defined/, ([, name]) => {
        const lower = name.toLowerCase();
        if (BUILTINS.has(lower) && name !== lower) return `Python diferencia maiúsculas de minúsculas. Escreva ${lower} com letras minúsculas.`;
        return `'${name}' não foi definido. Se é um texto, coloque entre aspas: "${name}".`;
    }],
    [/AttributeError: '(\w+)' object has no attribute '(\w+)'/, ([, type, name]) =>
        `${TYPE_NAMES[type] ?? `'${type}'`} não tem '${name}'. Confira o nome, ou se ele existe nesta versão do Python.`],
    [/SyntaxError/, () => "Erro de sintaxe. Verifique parênteses, aspas e dois pontos."]
];

const TYPE_NAMES = { str: "Texto (str)", int: "Número inteiro (int)", float: "Número decimal (float)", list: "Lista (list)", dict: "Dicionário (dict)" };

// The browser's Python (Skulpt) follows Python 3.7, so newer syntax a student may copy from a
// tutorial is a syntax error here. Said plainly, so it is not taken for a typo.
const NEWER_SYNTAX = [
    [/^\s*(match|case)\b.*:\s*$/, "O Python do EnCoder ainda não conhece match e case. Use if, elif e else."],
    [/:=/, "O Python do EnCoder ainda não conhece :=. Guarde o valor numa variável antes, numa linha só para isso."],
    [/\{[^{}]*=\s*(![rsa])?\s*(:[^{}]*)?\}/, "O Python do EnCoder ainda não aceita {nome=} nas f-strings. Escreva f\"nome={nome}\"."]
];

// `source` is the line the error points at, when known.
export function explainError(raw, source = "") {
    const line = raw.match(/on line (\d+)/)?.[1];
    const newer = /SyntaxError/.test(raw) && NEWER_SYNTAX.find(([pattern]) => pattern.test(source));
    if (newer) return line ? `${newer[1]} (linha ${line})` : newer[1];
    for (const [pattern, explain] of ERROR_HINTS) {
        const match = raw.match(pattern);
        if (match) return line ? `${explain(match)} (linha ${line})` : explain(match);
    }
    return raw.split("\n")[0];
}

const loadScript = (src) => new Promise((resolve, reject) => {
    document.head.append(Object.assign(document.createElement("script"), { src, onload: resolve, onerror: reject }));
});

let loading = null;

export function loadPython() {
    loading ??= loadScript(`${SKULPT_URL}skulpt.min.js`)
        .then(() => loadScript(`${SKULPT_URL}skulpt-stdlib.js`))
        .catch((error) => {
            loading = null;
            throw error;
        });
    return loading;
}

export class StoppedError extends Error {}

// `input` may return the typed text or a promise of it.
// Estúdio Web runs a project: `files` maps each .py path to its source, `entry` is the file to run,
// and `import` finds the project's files beside it. `normalize: false` runs the source exactly as
// written, the same text the downloaded project holds. `signal` stops a run that waits for input.
// `onOutput` receives everything printed so far, not only the newest part.
export async function runPython(code, { input = () => "", onOutput, files, entry, normalize = true, signal } = {}) {
    await loadPython();
    const { Sk } = window;
    let output = "";
    const prepare = (source) => normalize ? normalizeCode(source) : source;
    const folder = entry?.includes("/") ? entry.slice(0, entry.lastIndexOf("/") + 1) : "";

    // Time spent waiting for the student to type does not count against the time limit.
    const ask = async (prompt) => {
        if (signal?.aborted) throw new StoppedError();
        const started = Date.now();
        try {
            const typed = input(prompt);
            if (!signal) return await typed;
            return await new Promise((resolve, reject) => {
                const stop = () => reject(new StoppedError());
                signal.addEventListener("abort", stop, { once: true });
                Promise.resolve(typed).then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
            });
        } finally {
            if (Sk.execStart) Sk.execStart = new Date(Number(Sk.execStart) + Date.now() - started);
        }
    };

    // Where the error happened, for a project: the innermost file of the traceback and its line.
    const locate = (error) => {
        const frame = error?.traceback?.[0];
        if (!frame?.lineno || !files) return null;
        const file = frame.filename === "<stdin>.py" ? entry : frame.filename?.startsWith("./") ? folder + frame.filename.slice(2) : null;
        return file && files[file] !== undefined ? { file, line: frame.lineno } : null;
    };

    Sk.configure({
        __future__: Sk.python3,
        execLimit: TIME_LIMIT_MS,
        yieldLimit: 100,
        syspath: [], // a new list of loaded modules each run, so an edited file is imported fresh
        inputfun: ask,
        inputfunTakesPrompt: true,
        output: (text) => {
            output += text;
            onOutput?.(output);
        },
        read: (file) => {
            // Project files: Skulpt asks for "./name.py" when the program imports "name".
            const local = files && file.startsWith("./") ? files[folder + file.slice(2)] : undefined;
            if (local !== undefined) return prepare(local);
            const source = Sk.builtinFiles?.files[file];
            if (source === undefined) throw new Error(`File not found: '${file}'`);
            return source;
        }
    });

    try {
        await Sk.misceval.asyncToPromise(() => Sk.importMainWithBody("<stdin>", false, prepare(code), true));
        return { output };
    } catch (error) {
        if (error instanceof StoppedError || signal?.aborted) return { output, stopped: true };
        const location = locate(error);
        const text = location ? files[location.file] : code;
        const lineNumber = location?.line ?? Number(String(error).match(/on line (\d+)/)?.[1]);
        return { output, error: explainError(String(error), text.split("\n")[(lineNumber || 0) - 1] ?? ""), location };
    }
}
