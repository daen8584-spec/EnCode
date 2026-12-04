// How fill-in-the-blank answers are graded: `npm run test:units` in this folder.
// Every answer gets one of three outcomes: correct, a near miss with a hint to fix it, or wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBlank, tidySpaces } from "../js/grading.js";
import { ALL_LESSONS } from "../js/content.js";

const PRINT = { answer: "print", code: "___(42)", language: "python" };

const correct = (value, exercise) => assert.deepEqual(checkBlank(value, exercise), { ok: true }, `"${value}" should be correct`);
const wrong = (value, exercise) => {
    const result = checkBlank(value, exercise);
    assert.equal(result.ok, false, `"${value}" should not be correct`);
    assert.notEqual(result.near, true, `"${value}" should be wrong, not a near miss`);
};
const nearMiss = (value, exercise, hint) => {
    const result = checkBlank(value, exercise);
    assert.equal(result.ok, false, `"${value}" should not be correct`);
    assert.equal(result.near, true, `"${value}" should be a near miss`);
    assert.match(result.message, hint);
};

test("the right word is correct, with or without spaces around it", () => {
    correct("print", PRINT);
    correct("  print ", PRINT);
    correct("\tprint\n", PRINT);
});

test("code already around the blank is not counted twice", () => {
    correct("print()", PRINT);
    correct("print ()", PRINT);
    correct("<h1>", { answer: "h1", code: "<___>Olá</___>", language: "html" });
    correct("href=", { answer: "href", code: "<a ___=\"https://wikipedia.org\">", language: "html" });
    correct("color:", { answer: "color", code: "p { ___: blue; }", language: "css" });
    correct(".upper", { answer: "upper", code: "print(\"python\".___())", language: "python" });
});

test("a space inside a word is a near miss that asks to remove it", () => {
    nearMiss("pr int", PRINT, /espaço sobrando/);
    nearMiss("pri  nt", PRINT, /espaço sobrando/);
    nearMiss("back ground", { answer: "background", code: "body { ___: black; }", language: "css" }, /espaço sobrando/);
});

test("a missing space between words is a near miss that asks to add it", () => {
    nearMiss("0auto", { answer: "0 auto", code: "p { margin: ___; }", language: "css" }, /Falta um espaço/);
    nearMiss("fori", { answer: "for i", code: "___ in range(3):", language: "python" }, /Falta um espaço/);
});

test("spaces next to symbols do not change the code", () => {
    correct("- 1", { answer: "-1", code: "print(cores[___])", language: "python" });
    correct("x = 1", { answer: "x=1", code: "___", language: "python" });
    correct("0  auto", { answer: "0 auto", code: "p { margin: ___; }", language: "css" });
});

test("text inside quotes keeps its spaces", () => {
    assert.equal(tidySpaces("print( 'Olá,  mundo' )"), "print('Olá,  mundo')");
    nearMiss("\"Olá,mundo\"", { answer: "\"Olá, mundo\"", code: "print(___)", language: "python" }, /Falta um espaço/);
});

test("in Python, letter case is a near miss with a hint", () => {
    nearMiss("PRINT", PRINT, /minúsculas/);
    nearMiss("Print", PRINT, /minúsculas/);
    nearMiss("true", { answer: "True", code: "chuva = ___", language: "python" }, /Confira as letras/);
});

test("in HTML and CSS, letter case does not matter", () => {
    correct("H1", { answer: "h1", code: "<___>Olá</___>", language: "html" });
    correct("COLOR", { answer: "color", code: "p { ___: blue; }", language: "css" });
});

test("a small typo is a near miss; short words get no typo allowance", () => {
    nearMiss("prnt", PRINT, /letrinha diferente/);
    nearMiss("backgroud", { answer: "background", code: "body { ___: black; }", language: "css" }, /letrinha diferente/);
    wrong("p", { answer: "h1", code: "<___>Olá</___>", language: "html" });
    wrong("or", { answer: "if", code: "___ idade >= 18:", language: "python" });
});

test("a different word is wrong", () => {
    wrong("banana", PRINT);
    wrong("input", PRINT);
    wrong("margin", { answer: "padding", code: ".caixa { ___: 8px; }", language: "css" });
});

test("an empty answer asks the student to write one", () => {
    const result = checkBlank("   ", PRINT);
    assert.equal(result.ok, false);
    assert.match(result.message, /Escreva a resposta/);
});

const blanks = ALL_LESSONS.flatMap((lesson) => lesson.exercises).filter((exercise) => exercise.type === "blank");

test("every blank in the aulas accepts its own answers", () => {
    assert.ok(blanks.length > 0);
    for (const exercise of blanks) {
        for (const answer of [exercise.answer, ...(exercise.accept ?? [])]) {
            assert.deepEqual(checkBlank(answer, exercise), { ok: true }, `${exercise.id}: "${answer}"`);
        }
    }
});

test("every blank in the aulas asks to remove a space typed inside its answer", () => {
    const word = /^[\p{L}\p{N}_]{2,}$/u;
    for (const exercise of blanks.filter(({ answer }) => word.test(answer))) {
        const split = `${exercise.answer.slice(0, 1)} ${exercise.answer.slice(1)}`;
        nearMiss(split, exercise, /espaço sobrando/);
    }
});
