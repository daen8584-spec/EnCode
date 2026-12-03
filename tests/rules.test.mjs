// Firestore security rules, run against the emulator: `npm run test:rules` in this folder.
import { after, before, beforeEach, test } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import firebase from "firebase/compat/app";
import "firebase/compat/firestore";

const RULES = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
const ANA = "ana";
const BIA = "bia";

let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const userDoc = (db, uid) => db.collection("users").doc(uid);

// What js/progress.js writes after a lesson.
const session = (xp) => ({
    xp,
    streak: 1,
    lastPlayed: "2026-11-24",
    mistakes: ["py-1:0"],
    today: { date: "2026-11-24", mission: "first", xp, lessons: 1, reviews: 0 },
    completedLessons: ["py-1"]
});

before(async () => {
    env = await initializeTestEnvironment({ projectId: "demo-encoder", firestore: { rules: RULES } });
});
beforeEach(() => env.clearFirestore());
after(() => env?.cleanup());

const seed = (data) => env.withSecurityRulesDisabled((context) => userDoc(context.firestore(), ANA).set(data));

test("a student can create, read and update only their own document", async () => {
    await assertSucceeds(userDoc(as(ANA), ANA).set(session(16)));
    await assertSucceeds(userDoc(as(ANA), ANA).get());
    await assertFails(userDoc(as(BIA), ANA).get());
    await assertFails(userDoc(as(BIA), ANA).set({ xp: 1 }, { merge: true }));
    await assertFails(userDoc(env.unauthenticatedContext().firestore(), ANA).get());
});

test("a lesson saved in a transaction is accepted", async () => {
    await seed({ ...session(20), xp: 120 });
    const db = as(ANA);
    await assertSucceeds(db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(userDoc(db, ANA));
        transaction.set(userDoc(db, ANA), { ...session(0), xp: snapshot.data().xp + 32 }, { merge: true });
    }));
});

test("one save adds at most 50 XP and never takes XP away", async () => {
    await assertFails(userDoc(as(ANA), ANA).set({ xp: 51 }));
    await seed({ xp: 100 });
    await assertSucceeds(userDoc(as(ANA), ANA).set({ xp: 150 }, { merge: true }));
    await assertFails(userDoc(as(ANA), ANA).set({ xp: 201 }, { merge: true }));
    await assertFails(userDoc(as(ANA), ANA).set({ xp: 149 }, { merge: true }));
});

test("fields are limited to known names, types and sizes", async () => {
    await seed({ xp: 0 });
    const ana = userDoc(as(ANA), ANA);
    await assertFails(ana.set({ admin: true }, { merge: true }));
    await assertFails(ana.set({ streak: "7" }, { merge: true }));
    await assertFails(ana.set({ displayName: "a".repeat(61) }, { merge: true }));
    await assertFails(ana.set({ today: { date: "2026-11-24", bonus: 1 } }, { merge: true }));
    await assertSucceeds(ana.set({ displayName: "Ana", onboarded: true, chestOpened: "2026-11-24" }, { merge: true }));
});

test("documents with fields from older versions can still be updated", async () => {
    await seed({ xp: 10, legacy: "kept" });
    await assertSucceeds(userDoc(as(ANA), ANA).set({ xp: 20 }, { merge: true }));
});

test("nobody can delete a student's document", async () => {
    await seed({ xp: 10 });
    await assertFails(userDoc(as(ANA), ANA).delete());
});

const receipt = (db, uid, id) => userDoc(db, uid).collection("results").doc(id);

test("a student can write a receipt for their own results only, and never change it", async () => {
    await assertSucceeds(receipt(as(ANA), ANA, "r1").set({ date: "2026-11-24" }));
    await assertSucceeds(receipt(as(ANA), ANA, "r1").get());
    await assertFails(receipt(as(BIA), ANA, "r2").set({ date: "2026-11-24" }));
    await assertFails(receipt(as(BIA), ANA, "r1").get());
    await assertFails(receipt(as(ANA), ANA, "r1").set({ date: "2026-11-25" }));
    await assertFails(receipt(as(ANA), ANA, "r1").delete());
});

test("a receipt holds only its date", async () => {
    await assertFails(receipt(as(ANA), ANA, "r1").set({ date: "2026-11-24", xp: 50 }));
    await assertFails(receipt(as(ANA), ANA, "r2").set({ date: 20261124 }));
    await assertFails(receipt(as(ANA), ANA, "r".repeat(65)).set({ date: "2026-11-24" }));
});

// ---------- Estúdio Web projects ----------

const NOW = () => firebase.firestore.FieldValue.serverTimestamp();
const projectDoc = (db, uid, id = "p1") => userDoc(db, uid).collection("projects").doc(id);
const live = (revision, extra = {}) => ({
    name: "Meu Site", entries: { "index.html": { type: "file", text: "<h1>Oi</h1>" } },
    revision, writes: [`w${revision}`], updatedAt: NOW(), deleted: false, ...extra
});
const tombstone = (revision) => ({ deleted: true, revision, writes: [`w${revision}`], updatedAt: NOW() });

test("a project starts at revision 1, only its owner can see or change it", async () => {
    await assertFails(projectDoc(as(ANA), ANA).set(live(2)));
    await assertSucceeds(projectDoc(as(ANA), ANA).set(live(1)));
    await assertSucceeds(projectDoc(as(ANA), ANA).get());
    await assertFails(projectDoc(as(BIA), ANA).get());
    await assertFails(projectDoc(as(BIA), ANA).set(live(2)));
});

test("every save adds exactly one to the revision", async () => {
    await assertSucceeds(projectDoc(as(ANA), ANA).set(live(1)));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1)));
    await assertFails(projectDoc(as(ANA), ANA).set(live(3)));
    await assertSucceeds(projectDoc(as(ANA), ANA).set(live(2)));
});

test("a tombstone is final: its id is never used again, and projects are never removed", async () => {
    await assertSucceeds(projectDoc(as(ANA), ANA).set(live(1)));
    await assertFails(projectDoc(as(ANA), ANA).delete());
    await assertFails(projectDoc(as(ANA), ANA).set({ ...tombstone(2), name: "x" }), "a tombstone has no files");
    await assertSucceeds(projectDoc(as(ANA), ANA).set(tombstone(2)));
    await assertFails(projectDoc(as(ANA), ANA).set(live(3)));
    await assertFails(projectDoc(as(ANA), ANA).set(tombstone(3)));
});

test("a project has only its fields, a name, at most 120 files and 10 recent saves, and the server's time", async () => {
    const files = Object.fromEntries(Array.from({ length: 121 }, (_, i) => [`f${i}.html`, { type: "file", text: "" }]));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1, { xp: 50 })));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1, { name: "" })));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1, { name: "x".repeat(61) })));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1, { entries: files })));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1, { writes: Array.from({ length: 11 }, (_, i) => `w${i}`) })));
    await assertFails(projectDoc(as(ANA), ANA).set(live(1, { updatedAt: new Date() })));
    await assertFails(projectDoc(as(ANA), ANA, "x".repeat(65)).set(live(1)));
    await assertSucceeds(projectDoc(as(ANA), ANA).set(live(1)));
});

// ---------- Bit's anonymous weekly counts ----------

const stats = (db, week = "2026-W49") => db.collection("bitStats").doc(week);
const add = (n) => firebase.firestore.FieldValue.increment(n);

test("signed-in students can add to Bit's weekly counters, and nobody can read them", async () => {
    await assertSucceeds(stats(as(ANA)).set({ topic_css: add(1), source_finding: add(1) }, { merge: true }));
    await assertSucceeds(stats(as(BIA)).set({ topic_css: add(1), source_finding: add(1) }, { merge: true }));
    await assertSucceeds(stats(as(BIA)).set({ helped_css: add(3) }, { merge: true }));
    await assertFails(stats(as(ANA)).get());
    await assertFails(stats(env.unauthenticatedContext().firestore()).set({ topic_css: add(1) }, { merge: true }));
    await assertFails(stats(as(ANA)).delete());
});

test("the counters hold only counts: known names, never less, at most 50 at a time", async () => {
    await assertSucceeds(stats(as(ANA)).set({ topic_html: add(1) }, { merge: true }));
    await assertFails(stats(as(ANA)).set({ question: "Como faço uma lista?" }, { merge: true }));
    await assertFails(stats(as(ANA)).set({ helped_vocabulary: add(1) }, { merge: true }), "names from before topics were counted");
    await assertFails(stats(as(ANA)).set({ topic_html: add(-1) }, { merge: true }));
    await assertFails(stats(as(ANA)).set({ topic_html: add(51) }, { merge: true }));
    await assertFails(stats(as(ANA)).set({ topic_html: "muitos" }, { merge: true }));
    await assertFails(stats(as(ANA), "semana-1").set({ topic_html: add(1) }, { merge: true }));
});

test("a week holding counter names from an earlier version still takes new counts", async () => {
    await env.withSecurityRulesDisabled((context) => stats(context.firestore()).set({ helped_vocabulary: 2, topic_css: 1 }));
    await assertSucceeds(stats(as(ANA)).set({ topic_files: add(1) }, { merge: true }));
    await assertSucceeds(stats(as(ANA)).set({ topic_css: add(1), fallback_css: add(1) }, { merge: true }));
    await assertFails(stats(as(ANA)).set({ helped_vocabulary: add(1) }, { merge: true }), "old names never change");
    await assertFails(stats(as(ANA)).set({ topic_files: add(-1) }, { merge: true }));
});
