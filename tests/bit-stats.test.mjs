// Bit's anonymous weekly counts, sent to the emulator with the code the site uses.
// Part of `npm run test:rules` in this folder.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteApp, initializeApp } from "firebase/app";
import { connectFirestoreEmulator, doc, getFirestore, increment, setDoc } from "firebase/firestore/lite";
import { countFeedback, countQuestion, sendCounts } from "../js/studio-stats.js";

const RULES = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
const PROJECT = "demo-encoder";
let env;
let app;
let db;

function memoryStorage() {
    const items = new Map();
    return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: (key) => items.delete(key), items };
}

before(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: RULES } });
    app = initializeApp({ projectId: PROJECT }, "stats");
    db = getFirestore(app);
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
    connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: "ana" } });
});
beforeEach(() => env.clearFirestore());
after(async () => {
    await deleteApp(app);
    await env?.cleanup();
});

const read = async (week) => {
    let data;
    await env.withSecurityRulesDisabled(async (context) => { data = (await context.firestore().collection("bitStats").doc(week).get()).data(); });
    return data;
};

test("counts wait on the device as numbers only, and are added to the week's counters", async () => {
    const storage = memoryStorage();
    const day = new Date("2026-12-02T15:00:00");
    countQuestion(storage, { topic: "files", source: "finding" }, day);
    countQuestion(storage, { topic: "files", source: "fallback" }, day);
    countQuestion(storage, { topic: "unknown", source: "fallback" }, day);
    countFeedback(storage, { topic: "files", source: "finding" }, true, day);
    countFeedback(storage, { topic: "files", source: "lesson" }, false, day);

    const expected = {
        topic_files: 2, source_finding: 1, source_fallback: 2, fallback_files: 1, topic_unknown: 1, fallback_unknown: 1,
        helped_files: 1, notHelped_files: 1, notHelpedSource_lesson: 1
    };
    assert.deepEqual(JSON.parse(storage.getItem("encoder-bit-stats")), { "2026-W49": expected });

    await sendCounts({ doc, setDoc, increment }, db, storage);
    assert.deepEqual(await read("2026-W49"), expected);
    assert.deepEqual(JSON.parse(storage.getItem("encoder-bit-stats")), {});

    // A second device adds to the same week.
    const other = memoryStorage();
    countQuestion(other, { topic: "files", source: "vocabulary" }, day);
    await sendCounts({ doc, setDoc, increment }, db, other);
    assert.equal((await read("2026-W49")).topic_files, 3);
});

test("75 questions saved offline all reach the account, in writes of at most 50", async () => {
    const storage = memoryStorage();
    const day = new Date("2026-12-02T15:00:00");
    for (let i = 0; i < 75; i++) countQuestion(storage, { topic: "css", source: "vocabulary" }, day);
    assert.equal(JSON.parse(storage.getItem("encoder-bit-stats"))["2026-W49"].topic_css, 75);
    await sendCounts({ doc, setDoc, increment }, db, storage);
    assert.equal((await read("2026-W49")).topic_css, 75);
    assert.deepEqual(JSON.parse(storage.getItem("encoder-bit-stats")), {});
});

test("two sends at the same time add each question once", async () => {
    const storage = memoryStorage();
    countQuestion(storage, { topic: "html", source: "vocabulary" }, new Date("2026-12-02T15:00:00"));
    await Promise.all([
        sendCounts({ doc, setDoc, increment }, db, storage),
        sendCounts({ doc, setDoc, increment }, db, storage)
    ]);
    assert.equal((await read("2026-W49")).topic_html, 1);
    assert.deepEqual(JSON.parse(storage.getItem("encoder-bit-stats")), {});
});

test("a question asked while counts are being sent is not lost", async () => {
    const storage = memoryStorage();
    const day = new Date("2026-12-02T15:00:00");
    countQuestion(storage, { topic: "html", source: "vocabulary" }, day);
    let asked = false;
    const slowSet = async (...args) => {
        if (!asked) {
            asked = true;
            countQuestion(storage, { topic: "html", source: "vocabulary" }, day); // asked during the send
        }
        return setDoc(...args);
    };
    await sendCounts({ doc, setDoc: slowSet, increment }, db, storage);
    assert.equal((await read("2026-W49")).topic_html, 2, "sent in the same round, right after");
    assert.deepEqual(JSON.parse(storage.getItem("encoder-bit-stats")), {});
});

test("if the device cannot note what it sent, the send stops after one write", async () => {
    const items = new Map();
    const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: () => {} };
    countQuestion(storage, { topic: "css", source: "vocabulary" }, new Date("2026-12-02T15:00:00"));
    storage.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; // reads still work
    let writes = 0;
    const countingSet = (...args) => {
        writes += 1;
        if (writes > 3) throw new Error("kept sending the same counts");
        return setDoc(...args);
    };
    await sendCounts({ doc, setDoc: countingSet, increment }, db, storage);
    assert.equal(writes, 1);
    assert.equal((await read("2026-W49")).topic_css, 1);
});
