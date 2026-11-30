// The transactions that save progress, run on the emulator with the code the site uses.
// Part of `npm run test:rules` in this folder.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteApp, initializeApp } from "firebase/app";
import { connectFirestoreEmulator, doc, getDoc, getFirestore, runTransaction } from "firebase/firestore/lite";
import { applySession, claimChest, localDate } from "../js/progress-core.js";

const RULES = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
const PROJECT = "demo-encoder";
const ANA = "ana";
const FS = { doc, runTransaction };

let env;
const apps = [];

// A signed-in tab: its own Firebase app, as in the browser.
function tab(uid) {
    const app = initializeApp({ projectId: PROJECT }, `tab-${apps.length}`);
    apps.push(app);
    const db = getFirestore(app);
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
    connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: uid } });
    return db;
}

const read = async (db) => (await getDoc(doc(db, "users", ANA))).data();

const lesson = (id) => ({ id, lessonId: "py-1", xp: 16, missed: ["py-1:0"], passed: ["py-1:1"], date: localDate(), createdAt: 1 });
const review = (id) => ({ id, xp: 9, missed: [], passed: ["py-1:0"], date: localDate(), createdAt: 2 });

before(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: RULES } });
});
beforeEach(() => env.clearFirestore());
after(async () => {
    await Promise.all(apps.map((app) => deleteApp(app)));
    await env?.cleanup();
});

test("a lesson saved again after the tab lost track of it counts once", async () => {
    const db = tab(ANA);
    assert.equal(await applySession(FS, db, ANA, lesson("a1")), true);
    // The tab closed before it could forget the result; the next page sends it again.
    assert.equal(await applySession(FS, tab(ANA), ANA, lesson("a1")), false);
    const data = await read(db);
    assert.equal(data.xp, 16);
    assert.equal(data.today.lessons, 1);
    assert.equal(data.today.xp, 16);
    assert.deepEqual(data.completedLessons, ["py-1"]);
    assert.deepEqual(data.mistakes, ["py-1:0"]);
});

test("a review saved twice counts once", async () => {
    const db = tab(ANA);
    await applySession(FS, db, ANA, review("r1"));
    await applySession(FS, db, ANA, review("r1"));
    const data = await read(db);
    assert.equal(data.xp, 9);
    assert.equal(data.today.reviews, 1);
});

test("two tabs sending the same result at once count it once", async () => {
    const saved = await Promise.all([applySession(FS, tab(ANA), ANA, lesson("a1")), applySession(FS, tab(ANA), ANA, lesson("a1"))]);
    assert.deepEqual(saved.sort(), [false, true]);
    assert.equal((await read(tab(ANA))).xp, 16);
});

test("different results all count", async () => {
    const db = tab(ANA);
    await applySession(FS, db, ANA, lesson("a1"));
    await applySession(FS, db, ANA, review("r1"));
    const data = await read(db);
    assert.equal(data.xp, 25);
    assert.equal(data.today.lessons, 1);
    assert.equal(data.today.reviews, 1);
});

test("two tabs opening the same chest get one reward", async () => {
    const claim = { date: localDate(), reward: 20 };
    const db = tab(ANA);
    await applySession(FS, db, ANA, lesson("a1"));
    const rewards = await Promise.all([claimChest(FS, tab(ANA), ANA, claim), claimChest(FS, tab(ANA), ANA, claim)]);
    assert.deepEqual(rewards.sort(), [20, null]);
    const data = await read(db);
    assert.equal(data.xp, 36);
    assert.equal(data.chestOpened, claim.date);
});

test("a chest opened yesterday can be opened again today", async () => {
    const db = tab(ANA);
    assert.equal(await claimChest(FS, db, ANA, { date: "2026-11-23", reward: 10 }), 10);
    assert.equal(await claimChest(FS, db, ANA, { date: localDate(), reward: 15 }), 15);
    assert.equal((await read(db)).xp, 25);
});

test("two devices saving different results at once keep both", async () => {
    for (let round = 0; round < 10; round++) {
        await env.clearFirestore();
        const saved = await Promise.all([applySession(FS, tab(ANA), ANA, lesson(`a${round}`)), applySession(FS, tab(ANA), ANA, review(`r${round}`))]);
        assert.deepEqual(saved, [true, true]);
        assert.equal((await read(tab(ANA))).xp, 25, `round ${round}`);
    }
});

test("many tabs opening the same chest at once get one reward", async () => {
    for (let round = 0; round < 10; round++) {
        await env.clearFirestore();
        const claim = { date: localDate(), reward: 20 };
        const rewards = await Promise.all([1, 2, 3].map(() => claimChest(FS, tab(ANA), ANA, claim)));
        assert.deepEqual(rewards.filter((reward) => reward !== null), [20], `round ${round}`);
    }
});

test("a save the rules really refuse still fails", async () => {
    const tooMuch = { ...lesson("big"), xp: 51 };
    await assert.rejects(applySession(FS, tab(ANA), ANA, tooMuch), { code: "permission-denied" });
});
