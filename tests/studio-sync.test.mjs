// Estúdio Web projects synced with the account, on the emulator, with the code the site uses.
// Each "device" has its own Firestore client and its own storage, signed in as the same student.
// Part of `npm run test:rules` in this folder.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteApp, initializeApp } from "firebase/app";
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, runTransaction, serverTimestamp } from "firebase/firestore/lite";
import { fromTemplate, setText } from "../js/studio-project.js";
import { deviceStore, listProjects } from "../js/studio-store.js";
import { COPY_SUFFIX, isClean, syncAll, syncProject } from "../js/studio-sync.js";

const RULES = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
const PROJECT = "demo-encoder";
const ANA = "ana";
const FS = { doc, runTransaction, serverTimestamp, collection, getDocs };

let env;
const apps = [];

function memoryStorage() {
    const items = new Map();
    return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: (key) => items.delete(key) };
}

// A tablet: its own Firestore client and its own storage. `reopen()` is the same tablet after a reload.
function device() {
    const app = initializeApp({ projectId: PROJECT }, `device-${apps.length}`);
    apps.push(app);
    const db = getFirestore(app);
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
    connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: ANA } });
    const storage = memoryStorage();
    const tablet = {
        db,
        storage,
        store: deviceStore(storage, ANA),
        sync: (id, options) => syncProject(FS, db, ANA, tablet.store, id, options),
        syncAll: (options) => syncAll(FS, db, ANA, tablet.store, options),
        names: () => listProjects(storage, ANA).map((item) => item.name).sort(),
        // Edits a file the way the editor does: the project's text and its `updated` change.
        edit(id, path, text) {
            const project = tablet.store.get(id);
            setText(project, path, text);
            tablet.store.put(project);
        },
        text: (id, path) => tablet.store.get(id).entries[path].text
    };
    return tablet;
}

const cloud = async (id) => (await getDoc(doc(device().db, "users", ANA, "projects", id))).data();
const copies = (tablet) => tablet.names().filter((name) => name.endsWith(COPY_SUFFIX));
const crash = () => { throw new Error("the tablet closed"); };

// A project made on tablet A, sent to the account, and opened on tablet B.
async function shared() {
    const a = device();
    const b = device();
    const project = fromTemplate("Meu Site", "site");
    a.store.put(project);
    await a.sync(project.id);
    await b.syncAll();
    return { a, b, id: project.id };
}

before(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: RULES } });
});
beforeEach(() => env.clearFirestore());
after(async () => {
    await Promise.all(apps.map((app) => deleteApp(app)));
    await env?.cleanup();
});

test("a project goes to the account and the next edit raises its revision by one", async () => {
    const { a, b, id } = await shared();
    assert.equal((await cloud(id)).revision, 1);
    assert.ok(isClean(b.store.get(id)), "tablet B has the same copy");
    a.edit(id, "index.html", "<h1>Versão 2</h1>");
    await a.sync(id);
    assert.equal((await cloud(id)).revision, 2);
    assert.ok(isClean(a.store.get(id)));
    await b.syncAll();
    assert.equal(b.text(id, "index.html"), "<h1>Versão 2</h1>");
});

test("two tablets edit the same revision: the first edit stays, the second becomes a conflict copy, even after a reload", async () => {
    const { a, b, id } = await shared();
    a.edit(id, "index.html", "<h1>Da Ana no tablet A</h1>");
    b.edit(id, "index.html", "<h1>Da Ana no tablet B</h1>");
    await a.sync(id);
    const result = await b.sync(id);

    assert.match(result.notice, /foi mudado em outro aparelho/);
    assert.equal(b.text(id, "index.html"), "<h1>Da Ana no tablet A</h1>", "the original keeps the first save");
    assert.equal(b.text(result.copy, "index.html"), "<h1>Da Ana no tablet B</h1>", "the second edit is kept in the copy");
    assert.deepEqual(copies(b), [`Meu Site${COPY_SUFFIX}`]);

    // The copy reaches the account, and both tablets have both projects after a reload.
    await b.syncAll();
    const reloadedA = { ...a, store: deviceStore(a.storage, ANA) };
    await syncAll(FS, a.db, ANA, reloadedA.store);
    for (const tablet of [a, b]) {
        assert.deepEqual(tablet.names(), ["Meu Site", `Meu Site${COPY_SUFFIX}`]);
        assert.equal(tablet.store.get(result.copy).entries["index.html"].text, "<h1>Da Ana no tablet B</h1>");
        assert.equal(tablet.store.get(id).entries["index.html"].text, "<h1>Da Ana no tablet A</h1>");
    }
});

test("commit succeeded, reply lost: an ordinary save makes no copy and is not sent twice", async () => {
    const { b, id } = await shared();
    b.edit(id, "index.html", "<h1>Salvo, mas o tablet fechou</h1>");
    await assert.rejects(b.sync(id, { afterCommit: crash }));
    assert.equal((await cloud(id)).revision, 2, "the save reached the account");

    // Reopened: the pending save is recognized as its own.
    b.store = deviceStore(b.storage, ANA);
    await b.syncAll();
    assert.deepEqual(copies(b), []);
    assert.equal((await cloud(id)).revision, 2, "nothing was sent twice");
    assert.ok(isClean(b.store.get(id)));
    assert.equal(b.text(id, "index.html"), "<h1>Salvo, mas o tablet fechou</h1>");
});

test("commit succeeded, reply lost, then a real conflict: exactly one copy, with the latest text", async () => {
    const { a, b, id } = await shared();
    b.edit(id, "index.html", "<h1>B salvou</h1>");
    await assert.rejects(b.sync(id, { afterCommit: crash }));
    // Tablet A sees B's save and changes the page again.
    await a.syncAll();
    a.edit(id, "index.html", "<h1>A mudou depois</h1>");
    await a.sync(id);
    // Tablet B kept typing after its save, before it closed.
    b.store = deviceStore(b.storage, ANA);
    b.edit(id, "index.html", "<h1>B salvou e continuou</h1>");

    // The tablet closes again right after saving the copy, before the original is updated.
    const real = b.store;
    let copySaved = false;
    b.store = {
        ...real,
        put(project) {
            if (project.name.endsWith(COPY_SUFFIX)) copySaved = true;
            else if (copySaved && project.id === id) throw new Error("the tablet closed");
            real.put(project);
        }
    };
    await assert.rejects(b.sync(id));
    assert.ok(copySaved);

    // Reopened and synced twice more: still exactly one copy, with the latest text.
    b.store = deviceStore(b.storage, ANA);
    await b.syncAll();
    await b.syncAll();
    const [copyName] = copies(b);
    assert.equal(copies(b).length, 1);
    const copy = listProjects(b.storage, ANA).find((item) => item.name === copyName);
    assert.equal(b.text(copy.id, "index.html"), "<h1>B salvou e continuou</h1>");
    assert.equal(b.text(id, "index.html"), "<h1>A mudou depois</h1>");
});

test("commit succeeded, reply lost, nothing else changed: the next edit is an ordinary save", async () => {
    const { a, b, id } = await shared();
    await a.syncAll();
    b.edit(id, "index.html", "<h1>Primeira</h1>");
    await assert.rejects(b.sync(id, { afterCommit: crash }));
    b.store = deviceStore(b.storage, ANA);
    b.edit(id, "index.html", "<h1>Segunda</h1>");
    await b.syncAll();
    await b.syncAll();
    assert.deepEqual(copies(b), []);
    assert.equal((await cloud(id)).revision, 3);
    assert.equal((await cloud(id)).entries["index.html"].text, "<h1>Segunda</h1>");
});

test("typing while a save is on its way leaves the new text waiting for the next save", async () => {
    const { b, id } = await shared();
    b.edit(id, "index.html", "<h1>Enviando</h1>");
    await b.sync(id, { afterCommit: () => b.edit(id, "index.html", "<h1>Digitado durante o envio</h1>") });
    const project = b.store.get(id);
    assert.equal(project.entries["index.html"].text, "<h1>Digitado durante o envio</h1>");
    assert.ok(!isClean(project), "the newer text still has to be sent");
    await b.sync(id);
    assert.equal((await cloud(id)).entries["index.html"].text, "<h1>Digitado durante o envio</h1>");
    assert.ok(isClean(b.store.get(id)));
});

test("deleted on one tablet while the other has edits: the edits become a copy", async () => {
    const { a, b, id } = await shared();
    const deleted = a.store.get(id);
    deleted.sync = { ...deleted.sync, deleted: true };
    a.store.put(deleted);
    await a.sync(id);
    assert.equal((await cloud(id)).deleted, true);
    assert.equal(a.store.get(id), null);

    b.edit(id, "index.html", "<h1>Ainda quero isto</h1>");
    const result = await b.sync(id);
    assert.match(result.notice, /foi apagado em outro aparelho/);
    assert.equal(b.store.get(id), null);
    assert.equal(b.text(result.copy, "index.html"), "<h1>Ainda quero isto</h1>");
    assert.notEqual(result.copy, id, "a deleted id is never used again");
});

test("deleted offline on one tablet after the other changed it: the newer version stays", async () => {
    const { a, b, id } = await shared();
    const deleted = b.store.get(id);
    deleted.sync = { ...deleted.sync, deleted: true };
    b.store.put(deleted);
    a.edit(id, "index.html", "<h1>Mudei antes</h1>");
    await a.sync(id);

    const result = await b.sync(id);
    assert.match(result.notice, /mudou em outro aparelho antes de ser apagado/);
    assert.equal(b.text(id, "index.html"), "<h1>Mudei antes</h1>");
    assert.ok(isClean(b.store.get(id)) && !b.store.get(id).sync.deleted);
    assert.deepEqual(b.names(), ["Meu Site"]);
    assert.notEqual((await cloud(id)).deleted, true);
});

test("a clean copy follows a delete made on another tablet", async () => {
    const { a, b, id } = await shared();
    const deleted = a.store.get(id);
    deleted.sync = { ...deleted.sync, deleted: true };
    a.store.put(deleted);
    await a.sync(id);
    await b.syncAll();
    assert.deepEqual(b.names(), []);
});

test("a project over the size limit stays on the device and is not sent", async () => {
    const a = device();
    const project = fromTemplate("Grande", "blank");
    project.entries["index.html"].text = "x".repeat(210_000);
    a.store.put(project);
    assert.equal((await a.sync(project.id)).status, "paused");
    assert.equal(await cloud(project.id), undefined);
});

test("deleting while a save is on its way still deletes", async () => {
    const { b, id } = await shared();
    b.edit(id, "index.html", "<h1>Enviando</h1>");
    await b.sync(id, {
        afterCommit: () => {
            const project = b.store.get(id);
            b.store.put({ ...project, sync: { ...project.sync, deleted: true } });
        }
    });
    assert.deepEqual(b.names(), [], "still hidden on this tablet");
    await b.syncAll();
    assert.equal((await cloud(id)).deleted, true);
    assert.equal(b.store.get(id), null);
});

const markDeleted = (tablet, id) => {
    const project = tablet.store.get(id);
    tablet.store.put({ ...project, sync: { ...project.sync, deleted: true } });
};

test("save, reply lost, then delete: the account ends with a tombstone and the other tablet drops it", async () => {
    const { a, b, id } = await shared();
    b.edit(id, "index.html", "<h1>Salvo antes de apagar</h1>");
    await assert.rejects(b.sync(id, { afterCommit: crash }));
    b.store = deviceStore(b.storage, ANA);
    markDeleted(b, id);

    b.store = deviceStore(b.storage, ANA); // reopened again
    await b.syncAll();
    assert.equal((await cloud(id)).deleted, true, "the delete reached the account");
    assert.equal(b.store.get(id), null);
    await a.syncAll();
    assert.deepEqual(a.names(), []);
});

test("save, reply lost, then a newer edit elsewhere, then delete: the newer edit wins", async () => {
    const { a, b, id } = await shared();
    b.edit(id, "index.html", "<h1>B salvou</h1>");
    await assert.rejects(b.sync(id, { afterCommit: crash }));
    await a.syncAll();
    a.edit(id, "index.html", "<h1>A mudou depois</h1>");
    await a.sync(id);

    b.store = deviceStore(b.storage, ANA);
    markDeleted(b, id);
    const [result] = await b.syncAll();
    assert.match(result.notice, /mudou em outro aparelho antes de ser apagado/);
    assert.equal(b.text(id, "index.html"), "<h1>A mudou depois</h1>");
    assert.notEqual((await cloud(id)).deleted, true);
});

test("a project over the size limit can still be deleted from the account", async () => {
    const { a, b, id } = await shared();
    b.edit(id, "index.html", "x".repeat(210_000));
    assert.equal((await b.sync(id)).status, "paused");
    markDeleted(b, id);
    await b.syncAll();
    assert.equal((await cloud(id)).deleted, true);
    assert.equal(b.store.get(id), null);
    await a.syncAll();
    assert.deepEqual(a.names(), []);
});
