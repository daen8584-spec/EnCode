import { auth, db, doc, getDoc, runTransaction, setDoc } from "./firebase.js";
import { h } from "./dom.js";
import { applySession, DEFAULTS, localDate, sessionChanges } from "./progress-core.js";

const FS = { doc, runTransaction };

const uid = () => auth.currentUser.uid;
const userDoc = () => doc(db, "users", uid());

export { afterSession, currentStreak, localDate, todayCounts } from "./progress-core.js";

// Finished sessions wait on this device until the server has them, one key per session, so a
// tab that saves one never overwrites a session another tab added meanwhile.
const pendingPrefix = () => `encoder-pending:${uid()}:`;

function storage() {
    try {
        return localStorage;
    } catch {
        return null;
    }
}

function readPending() {
    const store = storage();
    if (!store) return [];
    const prefix = pendingPrefix();
    const sessions = [];
    for (const key of Object.keys(store)) {
        if (!key.startsWith(prefix)) continue;
        try {
            sessions.push(JSON.parse(store.getItem(key)));
        } catch {
            store.removeItem(key);
        }
    }
    return sessions.sort((a, b) => a.createdAt - b.createdAt);
}

// Throws when the device cannot store it.
const keepPending = (session) => localStorage.setItem(pendingPrefix() + session.id, JSON.stringify(session));

function dropPending(id) {
    try {
        localStorage.removeItem(pendingPrefix() + id);
    } catch {
        // The entry stays on this device. The next flush sends it again, which the account ignores (its receipt
        // exists), and until it is gone loadUserData shows it on top of the saved progress.
    }
}

// Earlier versions kept every waiting session in one list without ids. Give each one an id and its own key.
function moveOldPending() {
    const store = storage();
    const key = `encoder-pending:${uid()}`;
    let old;
    try {
        old = JSON.parse(store?.getItem(key) ?? "[]");
    } catch {
        return;
    }
    if (!Array.isArray(old) || !old.length) return;
    const moved = old.map((session, i) => ({ ...session, id: crypto.randomUUID(), createdAt: i }));
    try {
        moved.forEach(keepPending);
        store.removeItem(key);
    } catch {
        // All or nothing: a partial move would be moved again later under new ids.
        moved.forEach((session) => dropPending(session.id));
    }
}

// Errors that will never go away by retrying; such a session is dropped instead of retried forever.
const PERMANENT = new Set(["permission-denied", "invalid-argument"]);

// One tab at a time, so two tabs do not send the same waiting session together.
const exclusive = (task) => navigator.locks?.request("encoder-pending", task) ?? task();

// Sends the waiting sessions oldest first and stops at the first one that fails.
const flush = () => exclusive(async () => {
    moveOldPending();
    for (const session of readPending()) {
        try {
            await applySession(FS, db, uid(), session);
        } catch (error) {
            if (!PERMANENT.has(error.code)) throw error;
            console.error("The server refused a lesson result; dropping it", session, error);
        }
        dropPending(session.id);
    }
});

// Saves a finished lesson or review under `session.id`, which stays the same if the student retries.
// The session is stored on this device first, so leaving the page or losing the connection loses
// nothing; `sent` settles once the server has it. If the device cannot store it, it is sent right
// away instead, and the call fails when that fails too.
export async function recordSession(session) {
    const result = { ...session, date: localDate(), createdAt: Date.now() };
    try {
        keepPending(result);
    } catch (error) {
        console.warn("Could not keep the result on this device; sending it now", error);
        try {
            await applySession(FS, db, uid(), result);
        } catch (sendError) {
            if (!PERMANENT.has(sendError.code)) throw sendError;
            console.error("The server refused a lesson result; dropping it", result, sendError);
        }
        return { sent: Promise.resolve() };
    }
    return { sent: flush() };
}

function showLoadError() {
    document.body.classList.remove("is-loading");
    document.body.append(h("div", { className: "load-error", role: "alert" },
        h("div", { className: "load-error-card card" },
            h("h1", { textContent: "Não conseguimos carregar seu progresso" }),
            h("p", { className: "muted", textContent: "Verifique sua internet e tente de novo. Nada do que você já fez foi perdido." }),
            h("button", { type: "button", className: "button", textContent: "Tentar de novo", onclick: () => location.reload() })
        )
    ));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function loadUserData() {
    await flush().catch((error) => console.warn("Saved lessons are still waiting to be sent", error));
    for (let attempt = 1; ; attempt++) {
        try {
            const snapshot = await getDoc(userDoc());
            const data = { ...DEFAULTS, ...snapshot.data() };
            // Show sessions that are still waiting to be saved as if they were.
            for (const session of readPending()) Object.assign(data, sessionChanges(data, session));
            return data;
        } catch (error) {
            console.error("Could not load user data", error);
            if (attempt < 2) {
                await wait(1000);
                continue;
            }
            // Never hand the page blank data: saving on top of it would overwrite the real progress.
            showLoadError();
            return new Promise(() => {});
        }
    }
}

export const saveUserData = (data) => setDoc(userDoc(), data, { merge: true });
