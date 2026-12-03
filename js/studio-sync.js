// Keeps Estúdio Web projects in the student's account, so they open on any device.
//
// The device always comes first: every change is saved here, and the account is told afterwards.
// Each project remembers, in project.sync, what the account had the last time they agreed:
//   revision   the account's revision this copy is based on (0: never sent)
//   synced     project.version at that revision (null: never sent)
//   deleted    deleted on this device, the account not told yet
//   pending    the save or delete being sent: { kind, base, attempts, copyId }, recorded before
//              anything is sent. Each attempt is { writeId, kind, version }: what it asked for and the
//              version of the project it sent. After a reload, an attempt found in the account is
//              known to have landed, and only what it sent counts as done.
//
// In the account, users/{uid}/projects/{id} is live ({ name, entries, revision, writes, ... }) or a
// tombstone ({ deleted: true, revision, writes, ... }). `writes` keeps the ids of the last saves,
// so a device that lost the reply to its own save still knows it landed.
//
// Nothing here imports Firebase: Firestore's functions come in as `fs`, so the tests run this code
// on the emulator with the npm build of the SDK.
import { MAX_PROJECT_BYTES, sizeOf } from "./studio-project.js";

const MAX_WRITES = 10;
export const COPY_SUFFIX = " (cópia de conflito)";

export const syncOf = (project) => ({ revision: 0, synced: null, deleted: false, pending: null, ...project.sync });
const versionOf = (project) => project.version ?? 0;

// The account has exactly this copy.
export function isClean(project) {
    const sync = syncOf(project);
    return !sync.pending && !sync.deleted && sync.revision > 0 && sync.synced === versionOf(project);
}

// Over the size Estúdio promises to keep in the account: it stays on the device until it is smaller.
export const tooBigToSync = (project) => sizeOf(project) > MAX_PROJECT_BYTES;

const copyName = (name) => `${name.slice(0, 38)}${COPY_SUFFIX}`;

// Records the write about to be sent, as a new attempt beside any earlier ones that may have
// landed without a reply. The copy id stays the same, so a conflict makes one copy however many
// times it is retried.
export function prepare(project, newId = () => crypto.randomUUID()) {
    const sync = syncOf(project);
    const earlier = sync.pending?.attempts ?? [];
    return {
        ...project,
        sync: {
            ...sync,
            pending: {
                kind: sync.deleted ? "delete" : "save",
                base: sync.revision,
                copyId: sync.pending?.copyId ?? newId(),
                attempts: [...earlier, { writeId: newId(), kind: sync.deleted ? "delete" : "save", version: versionOf(project) }].slice(-MAX_WRITES)
            }
        }
    };
}

// The account's copy as this device keeps it. `version` continues from the copy it replaces.
const fromCloud = (id, cloud, now, replaced = null) => {
    const version = (replaced ? versionOf(replaced) : 0) + 1;
    return {
        id,
        name: cloud.name,
        created: replaced?.created ?? now,
        updated: now,
        version,
        entries: cloud.entries,
        sync: { revision: cloud.revision, synced: version, deleted: false, pending: null }
    };
};

const plain = (cloud) => cloud && ({
    name: cloud.name, entries: cloud.entries, revision: cloud.revision, writes: cloud.writes ?? [], deleted: Boolean(cloud.deleted)
});

// Sends a prepared project in one transaction and says what happened. It changes nothing on the
// device: Firestore may run the callback more than once, so the result is settled afterwards.
export function commit({ doc, runTransaction, serverTimestamp }, db, uid, project) {
    const { pending } = project.sync;
    const attempt = pending.attempts.at(-1);
    const ref = doc(db, "users", uid, "projects", project.id);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(ref);
        const cloud = snapshot.exists() ? plain(snapshot.data()) : null;
        // An earlier attempt landed: the newest one found is what the account has from this device.
        const landed = [...pending.attempts].reverse().find((earlier) => cloud?.writes.includes(earlier.writeId));
        // A save that landed does not finish a delete asked for since: the delete still has to be
        // written, on top of that save if nobody else wrote after it.
        const saveBeforeDelete = landed && pending.kind === "delete" && landed.kind !== "delete" && !cloud.deleted;
        if (landed && !saveBeforeDelete) return { outcome: "landed", cloud, ...landed };
        if (cloud?.deleted) return { outcome: "tombstone", cloud };
        const revision = cloud?.revision ?? 0;
        const base = saveBeforeDelete && cloud.writes.at(-1) === landed.writeId ? revision : pending.base;
        if (cloud && revision !== base) return { outcome: "conflict", cloud };
        const writes = [...(cloud?.writes ?? []), attempt.writeId].slice(-MAX_WRITES);
        if (pending.kind === "delete") {
            if (!cloud) return { outcome: "deleted" };
            transaction.set(ref, { deleted: true, revision: revision + 1, writes, updatedAt: serverTimestamp() });
            return { outcome: "deleted" };
        }
        transaction.set(ref, {
            name: project.name, entries: project.entries, deleted: false,
            revision: revision + 1, writes, updatedAt: serverTimestamp()
        });
        return { outcome: "saved", revision: revision + 1, ...attempt };
    });
}

const sameContent = (a, b) => a.name === b.name && JSON.stringify(a.entries) === JSON.stringify(b.entries);

// What the device keeps after a commit. `current` is the project as it is now, which may have edits
// typed while the commit was on its way; `prepared` is what was sent.
// Returns { project } (null when it is gone), plus `copy` and `notice` when the student must know.
export function settle(current, prepared, result, now = Date.now()) {
    const { pending } = prepared.sync;
    // The version the account now has from this device: the one the saved or landed attempt sent.
    const sent = result.version ?? pending.attempts.at(-1).version;
    const acknowledged = (revision) => ({
        project: { ...current, sync: { revision, synced: sent, deleted: false, pending: null } }
    });
    const keepAsCopy = (cloud, notice) => {
        const copy = { ...current, id: pending.copyId, name: copyName(current.name), sync: { revision: 0, synced: null, deleted: false, pending: null } };
        return { project: cloud ? fromCloud(current.id, cloud, now, current) : null, copy, notice: notice(copy) };
    };
    const changedHere = versionOf(current) !== sent;
    const { outcome, cloud } = result;

    if (outcome === "saved") return acknowledged(result.revision);
    if (outcome === "deleted") return { project: null };

    const deletedThere = (copy) => `"${current.name}" foi apagado em outro aparelho. Suas mudanças estão em "${copy.name}".`;

    if (outcome === "landed") {
        if (pending.kind === "delete") return { project: null };
        // This save landed and then the project was deleted elsewhere: only edits made after it are kept.
        if (cloud.deleted) return changedHere ? keepAsCopy(null, deletedThere) : { project: null };
        if (cloud.writes.at(-1) === result.writeId) return acknowledged(cloud.revision);
        // Another device saved after this one. Without newer edits here, its version is simply newer.
        if (!changedHere) return { project: fromCloud(current.id, cloud, now, current) };
    }

    // Deleted elsewhere before this save arrived: the edits made here become a copy.
    if (outcome === "tombstone") return pending.kind === "delete" ? { project: null } : keepAsCopy(null, deletedThere);

    // The account has a version this device has not seen.
    if (pending.kind === "delete") {
        return {
            project: fromCloud(current.id, cloud, now, current),
            notice: `"${cloud.name}" mudou em outro aparelho antes de ser apagado aqui, então ele não foi apagado. Se quiser, apague de novo.`
        };
    }
    if (sameContent(current, cloud)) return { project: fromCloud(current.id, cloud, now, current) };
    return keepAsCopy(cloud, (copy) =>
        `"${cloud.name}" foi mudado em outro aparelho. Ele ficou com essa versão, e as suas mudanças estão em "${copy.name}".`);
}

// For a clean copy: take what the account has, if it is newer. Returns { project } or { project: null }.
export function pull(current, cloud, now = Date.now()) {
    if (!cloud) return { project: { ...current, sync: { ...syncOf(current), revision: 0, synced: null } } }; // send it again
    if (cloud.deleted) return { project: null };
    if (cloud.revision > syncOf(current).revision) return { project: fromCloud(current.id, cloud, now, current) };
    return { project: current };
}

export async function fetchProjects({ collection, getDocs }, db, uid) {
    const snapshot = await getDocs(collection(db, "users", uid, "projects"));
    return new Map(snapshot.docs.map((document) => [document.id, plain(document.data())]));
}

// Brings one project and the account into agreement. `store` reads and writes the device:
// { get(id), put(project), remove(id) }; get returns the newest copy, including unsaved typing.
// `cloud` is the account's copy when already fetched (undefined: not fetched).
// Returns { status, notice } where status is "synced", "paused" or "gone".
export async function syncProject(fs, db, uid, store, id, { cloud, newId, now = () => Date.now(), afterCommit } = {}) {
    const current = store.get(id);
    if (!current) return { status: "gone" };
    // The size limit is for what the account keeps; a delete sends no files, so it always goes.
    if (tooBigToSync(current) && !syncOf(current).deleted) return { status: "paused" };

    if (isClean(current)) {
        if (cloud === undefined) return { status: "synced" };
        const { project } = pull(current, cloud, now());
        if (!project) store.remove(id);
        else if (project !== current) store.put(project);
        return { status: project ? "synced" : "gone" };
    }

    const prepared = prepare(current, newId);
    store.put(prepared);
    const result = await commit(fs, db, uid, prepared);
    afterCommit?.(result); // tests stop here to act out a tablet closing before the reply is recorded

    const latest = store.get(id) ?? prepared;
    const settled = settle(latest, prepared, result, now());
    const { copy, notice } = settled;
    let { project } = settled;
    // Deleted here while this save was on its way: the delete still has to be sent.
    if (project && syncOf(latest).deleted && prepared.sync.pending.kind !== "delete") {
        project = { ...project, sync: { ...project.sync, deleted: true } };
    }
    if (copy && !store.get(copy.id)) store.put(copy); // the copy first, and only once
    if (project) store.put(project);
    else store.remove(id);
    return { status: project ? "synced" : "gone", notice, copy: copy?.id ?? null };
}

// Everything on the device and in the account, brought into agreement: work done here first, then
// projects that exist only in the account. `store.ids()` lists every project here, deleted ones too.
export async function syncAll(fs, db, uid, store, options = {}) {
    const cloud = await fetchProjects(fs, db, uid);
    const results = [];
    const here = store.ids();
    for (const id of here) results.push({ id, ...await syncProject(fs, db, uid, store, id, { ...options, cloud: cloud.get(id) ?? null }) });
    // Only projects this device never had: the list above was fetched before any of those syncs.
    for (const [id, data] of cloud) {
        if (!data.deleted && !here.includes(id) && !store.get(id)) {
            store.put(fromCloud(id, data, (options.now ?? Date.now)()));
            results.push({ id, status: "synced" });
        }
    }
    return results;
}
