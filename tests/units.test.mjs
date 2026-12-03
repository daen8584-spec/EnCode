// When finishing a lesson completes its unit: `npm run test:units` in this folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { completesUnit, findLesson, TRACKS } from "../js/content.js";

const unit = TRACKS.find((track) => track.id === "python").units[0];
const required = unit.lessons.filter((lesson) => !lesson.creative);
const creative = unit.lessons.find((lesson) => lesson.creative);
const last = required.at(-1);
const allBut = (lesson) => required.filter((other) => other !== lesson).map((other) => other.id);

test("every lesson knows its unit", () => {
    for (const track of TRACKS) {
        for (const each of track.units) assert.ok(each.lessons.every((lesson) => lesson.unit === each));
    }
});

test("a review has no unit and completes nothing", () => {
    const review = { title: "Revisão", review: true, teach: [], exercises: findLesson("py-1").exercises };
    assert.equal(completesUnit(review, allBut(last)), false);
});

test("the last required lesson completes the unit", () => {
    assert.equal(completesUnit(last, allBut(last)), true);
});

test("a required lesson with another still open does not", () => {
    assert.equal(completesUnit(last, allBut(last).slice(1)), false);
});

test("replaying a lesson in a finished unit does not", () => {
    assert.equal(completesUnit(last, required.map((lesson) => lesson.id)), false);
});

test("a creative lesson after the unit is finished does not", () => {
    assert.ok(creative, "the first Python unit should have a creative lesson");
    assert.equal(completesUnit(creative, required.map((lesson) => lesson.id)), false);
});

test("Bit says what each aula taught when it ends", async () => {
    const { ALL_LESSONS } = await import("../js/content.js");
    for (const lesson of ALL_LESSONS.filter((item) => !item.challenge && !item.machine && !item.creative)) {
        assert.match(lesson.learned ?? "", /^Você .{10,70}!$/, `${lesson.id} needs a "learned" line`);
    }
});

test("newer Python syntax is named as such, not taken for a typo", async () => {
    const { explainError } = await import("../js/python.js");
    const syntax = "SyntaxError: bad input on line 1";
    assert.match(explainError(syntax, "match comando:"), /match e case/);
    assert.match(explainError(syntax, "if (n := 5) > 3:"), /:=/);
    assert.match(explainError(syntax, 'print(f"{nome=}")'), /\{nome=\}/);
    assert.match(explainError(syntax, "print('oi'"), /Erro de sintaxe/, "an ordinary mistake keeps the usual hint");
    assert.match(explainError("AttributeError: 'str' object has no attribute 'removeprefix' on line 1"), /^Texto \(str\) não tem 'removeprefix'/);
});

test("the site and the emulator tests use the same Firebase version", () => {
    const site = readFileSync(new URL("../js/firebase.js", import.meta.url), "utf8");
    const versions = new Set(site.match(/firebasejs\/[\d.]+\//g).map((path) => path.split("/")[1]));
    const tests = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8")).devDependencies.firebase;
    assert.deepEqual([...versions], [tests], "js/firebase.js and tests/package.json name one version");
});
