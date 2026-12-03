// How Bit answers a question typed in Estúdio Web, from the lessons and the project: a direct question about a word
// ("O que é margin?") is answered from the lessons first; a question about something not working
// ("Por que minha página está sem cor?") is answered from what Bit found in the project; a
// "Como faço…?" question is matched to the lesson word that does it. No DOM here, so Node tests it.
import { TRACKS } from "./content.js";

const fold = (text) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Every word the lessons teach: { term, language, meaning, lines, example, lesson: { id, title } }.
export const VOCABULARY = [];
for (const track of TRACKS) {
    for (const lesson of track.lessons) {
        for (const card of lesson.teach ?? []) {
            if (!card.term || !card.meaning || VOCABULARY.some((entry) => entry.term === card.term && entry.language === track.id)) continue;
            VOCABULARY.push({
                term: card.term, language: track.id, meaning: card.meaning, lines: card.lines ?? [],
                example: card.example?.code ?? "", lesson: { id: lesson.id, title: lesson.title }
            });
        }
    }
}

const find = (term, language) => {
    const matches = VOCABULARY.filter((entry) => fold(entry.term) === fold(term) || fold(entry.term) === `.${fold(term)}`);
    return matches.find((entry) => entry.language === language) ?? matches[0] ?? null;
};

// Words that are also everyday Portuguese, so they only count when asked about directly.
const COMMON_WORDS = new Set(["a", "e", "o", "em", "p", "if", "for", "and", "or", "int", "max", "sum", "class"]);

// "Como faço…?": what the student wants to do, and the lesson word that does it, as [term, language].
// A function picks by the language of the open file.
const INTENTS = [
    [/tamanho d[ao] (letra|texto|fonte)|letra (maior|menor)|fonte/, ["font-size", "css"]],
    [/cor de fundo|fundo/, ["background", "css"]],
    [/negrito/, ["font-weight", "css"]],
    [/centraliz|no centro|no meio/, ["text-align", "css"]],
    [/espaco (de )?dentro|preenchimento/, ["padding", "css"]],
    [/espaco|espacamento|afastar|distancia/, ["margin", "css"]],
    [/arredond|redond|cantos/, ["border-radius", "css"]],
    [/borda|contorno/, ["border", "css"]],
    [/largura/, ["width", "css"]],
    [/lado a lado|uma do lado da outra/, ["display", "css"]],
    [/\bcor\b|cores|colorir|pintar/, ["color", "css"]],
    [/imagem|foto|figura|desenho/, ["img", "html"]],
    [/\blink\b|outra pagina|ligar (as )?paginas/, ["a", "html"]],
    [/botao/, ["button", "html"]],
    [/titulo/, ["h1", "html"]],
    [/paragrafo/, ["p", "html"]],
    [/caixa de texto|campo/, ["input", "html"]],
    [/classe/, [".classe", "css"]],
    [/lista/, (language) => language === "python" ? ["list", "python"] : ["ul", "html"]],
    [/mostrar|escrever na tela|imprimir|aparecer na tela/, ["print", "python"]],
    [/guardar|variavel/, ["variável", "python"]],
    [/repetir|repeticao|varias vezes|laco|loop/, ["for", "python"]],
    [/enquanto/, ["while", "python"]],
    [/\bse\b|condicao|decidir|decisao/, ["if", "python"]],
    [/funcao|funcoes/, ["def", "python"]]
];

// Answers for things the lessons do not have a word card for.
const EXTRA_ANSWERS = [
    [/pergunt|digitar|resposta|input/, {
        title: "input()",
        text: "Use input() para perguntar algo e guardar o que a pessoa digitar.",
        example: 'nome = input("Qual é o seu nome? ")\nprint("Olá, " + nome)',
        language: "python"
    }],
    [/import|outro arquivo|usar (as )?funcoes de/, {
        title: "import",
        text: "Para usar as funções de outro arquivo .py da mesma pasta, escreva import e o nome dele, sem o .py.",
        example: "import jogo\n\nprint(jogo.saudacao(\"Ana\"))",
        language: "python"
    }]
];

const PROBLEM = /por ?que|nao (funciona|aparece|muda|mudou|mostra|carrega|abre|pega|deu)|sem (cor|estilo|imagem)|sumiu|\berr(o|ad)|quebr|problema|bug|esta estranh/;

const TOPICS = [
    [/\bcor\b|cores|estilo|css|fundo|letra|fonte|bonit|sem cor/, "style"],
    [/imagem|foto|figura/, "image"],
    [/\blink\b|pagina|clic/, "page"],
    [/python|programa|executar|rodar|\.py\b|import/, "python"],
    [/\btag\b|html/, "html"]
];

// The lesson to suggest when nothing in the project explains a problem.
const TOPIC_LESSON = { style: ["color", "css"], image: ["img", "html"], page: ["a", "html"], python: ["print", "python"], html: ["h1", "html"] };

const lessonFor = (topic, language) => {
    const [term, lang] = TOPIC_LESSON[topic] ?? TOPIC_LESSON[language === "python" ? "python" : language === "css" ? "style" : "html"];
    return find(term, lang)?.lesson ?? null;
};

// `findings` come from checkProject(); `language` is that of the open file ("html", "css" or "python").
// Returns one of:
//   { kind: "term", entry }                  a word from the lessons
//   { kind: "extra", answer }                a short answer for something with no word card
//   { kind: "findings", findings }           what in the project explains the problem
//   { kind: "nothing-found", lesson }        a problem question, with nothing found to explain it
//   { kind: "unknown" }
export function answer(question, { findings = [], language = "html" } = {}) {
    const text = fold(question).replace(/[?!.,;]+/g, " ").replace(/\s+/g, " ").trim();
    if (!text) return { kind: "unknown" };

    // 1. A direct question about a word.
    const asked = text.match(/(?:o que (?:e|eh|significa|faz|quer dizer)|para que serve|pra que serve|como (?:uso|usar|funciona)) (?:o |a |um |uma |os |as )?([<\/]*[\w.#-]+)/);
    const direct = asked && find(asked[1].replace(/[<>\/]/g, ""), language);
    if (direct) return { kind: "term", entry: direct };
    for (const token of text.split(" ")) {
        const word = token.replace(/^[<\/]+|>$/g, "");
        if (word.length < 2 || COMMON_WORDS.has(word)) continue;
        const entry = find(word, language);
        if (entry && (word.length >= 3 || /\d/.test(word))) return { kind: "term", entry };
    }

    // 2. Something is not working: lead with what Bit found about it.
    if (PROBLEM.test(text)) {
        const topic = TOPICS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
        const relevant = findings.filter((finding) => !finding.stale && (!topic || finding.topic === topic));
        if (relevant.length) return { kind: "findings", findings: relevant };
        return { kind: "nothing-found", topic, lesson: lessonFor(topic, language) };
    }

    // 3. "Como faço…?"
    for (const [pattern, extra] of EXTRA_ANSWERS) {
        if (pattern.test(text) && extra.language === language) return { kind: "extra", answer: extra };
    }
    for (const [pattern, target] of INTENTS) {
        if (!pattern.test(text)) continue;
        const [term, lang] = typeof target === "function" ? target(language) : target;
        const entry = find(term, lang);
        if (entry) return { kind: "term", entry };
    }
    return { kind: "unknown" };
}

// What a question was about and where Bit's answer came from, for the anonymous weekly counts
// (studio-stats.js). Only these categories are counted, never the question itself.
//   topic:  "html", "css", "python", "files" (links between files) or "unknown", read from the
//           question's own words, so a question Bit could not answer still has its topic
//   source: "vocabulary" (a word card or a short built-in answer), "lesson" (only a lesson to read),
//           "finding" (something Bit found in the project) or "fallback" (no answer)
const QUESTION_TOPICS = [
    [/\blink\b|caminho|pasta|arquivo|\bhref\b|\bsrc\b|\.\.\/|imagem|foto|figura|outra pagina|\w\.(html|css|png|webp)\b/, "files"],
    [/python|\w\.py\b|\bprint\b|\binput\b|\bdef\b|funcao|variavel|\bimport|programa|executar|rodar|laco|repetir|\bwhile\b|\belif\b/, "python"],
    [/\bcss\b|\bcor\b|cores|fundo|letra|fonte|estilo|margem|margin|padding|espaco|borda|centraliz|tamanho|negrito|largura|arredond/, "css"],
    [/\bhtml\b|\btag\b|titulo|paragrafo|botao|tabela|formulario|menu|cabecalho|rodape|<[a-z]|\bh[1-6]\b|\bdiv\b|\bul\b/, "html"]
];
const FINDING_TOPICS = { style: "css", html: "html", python: "python", image: "files", page: "files" };

// `language` is the open file's, for words that mean different things in each ("lista").
export function questionTopic(question, language = "html") {
    const text = fold(question);
    const topic = QUESTION_TOPICS.find(([pattern]) => pattern.test(text))?.[1];
    if (topic) return topic;
    return /lista/.test(text) ? (language === "python" ? "python" : "html") : null;
}

function answerTopic(reply) {
    switch (reply.kind) {
        case "term": return reply.entry.language;
        case "extra": return reply.answer.language;
        case "findings": {
            const [first] = reply.findings;
            return first.kind === "broken-link" || first.kind === "unstyled-page" ? "files" : FINDING_TOPICS[first.topic];
        }
        case "nothing-found": return FINDING_TOPICS[reply.topic];
        default: return null;
    }
}

const SOURCES = { term: "vocabulary", extra: "vocabulary", findings: "finding", "nothing-found": "lesson" };

export function classify(reply, question = "", language = "html") {
    return {
        topic: questionTopic(question, language) ?? answerTopic(reply) ?? "unknown",
        source: SOURCES[reply.kind] ?? "fallback"
    };
}
