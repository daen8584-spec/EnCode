// Anonymous weekly counts of what students ask Bit, to see how often Bit fails to help and on which
// topics. Only counters are kept: no question text, code, file names or anything about the student.
// Counts wait on this device and are added to bitStats/{week} when online. They are approximate:
// a tab that closes right after a send, before it forgets what it sent, sends it again next time.
// Nothing here imports Firebase: Firestore's functions come in as `fs`.

const TOPICS = ["html", "css", "python", "files", "unknown"];
const SOURCES = ["vocabulary", "lesson", "finding", "fallback"];

// topic_<topic>        questions about each topic (the denominator)
// source_<source>      where each answer came from
// fallback_<topic>     questions on each topic that Bit could not answer
// helped_<topic>       "Ajudou" taps, by the question's topic
// notHelped_<topic>    "Não ajudou" taps, by the question's topic
// notHelpedSource_<source>  "Não ajudou" taps, by where the answer came from (a lesson that did not help)
// Silence is not counted: no tap says nothing about whether an answer helped.
export const COUNTERS = [
    ...TOPICS.map((topic) => `topic_${topic}`),
    ...SOURCES.map((source) => `source_${source}`),
    ...TOPICS.map((topic) => `fallback_${topic}`),
    ...TOPICS.map((topic) => `helped_${topic}`),
    ...TOPICS.map((topic) => `notHelped_${topic}`),
    ...SOURCES.map((source) => `notHelpedSource_${source}`)
];
export const MAX_STEP = 50; // the most one write may add to a counter (firestore.rules)

const KEY = "encoder-bit-stats";

// The ISO week of a date, like "2026-W49": counts are kept by week, never by day or time.
export function weekOf(date = new Date()) {
    const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const weekday = day.getUTCDay() || 7;
    day.setUTCDate(day.getUTCDate() + 4 - weekday);
    const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
    const week = Math.ceil(((day - yearStart) / 86_400_000 + 1) / 7);
    return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function read(storage) {
    try {
        return JSON.parse(storage.getItem(KEY)) ?? {};
    } catch {
        return {};
    }
}

// Returns false when the device refuses (storage full or off): counts are a nicety, so that is not
// an error, but a send must not go on without being able to note what it sent.
function write(storage, waiting) {
    try {
        storage.setItem(KEY, JSON.stringify(waiting));
        return true;
    } catch {
        return false;
    }
}

// Adds one to each counter for this week, on the device. Unknown names are ignored.
export function count(storage, counters, date = new Date()) {
    const waiting = read(storage);
    const week = weekOf(date);
    waiting[week] ??= {};
    for (const name of counters) if (COUNTERS.includes(name)) waiting[week][name] = (waiting[week][name] ?? 0) + 1;
    write(storage, waiting);
}

export function countQuestion(storage, { topic, source }, date) {
    count(storage, [`topic_${topic}`, `source_${source}`, ...(source === "fallback" ? [`fallback_${topic}`] : [])], date);
}

export function countFeedback(storage, { topic, source }, helped, date) {
    count(storage, helped ? [`helped_${topic}`] : [`notHelped_${topic}`, `notHelpedSource_${source}`], date);
}

// One sender at a time, across tabs where the browser can tell, and within this page always.
let queue = Promise.resolve();
const exclusive = (task) => {
    const run = () => globalThis.navigator?.locks ? navigator.locks.request("encoder-bit-stats", task) : task();
    const result = queue.then(run, run);
    queue = result.catch(() => {});
    return result;
};

// Adds what waits on this device to the account's weekly counters and forgets what was sent.
// Each write adds at most MAX_STEP to a counter, so larger totals go in several writes.
// Fails quietly offline; the counts wait for the next time.
export const sendCounts = ({ doc, setDoc, increment }, db, storage) => exclusive(async () => {
    for (;;) {
        const waiting = read(storage); // read again once this sender has the lock
        const week = Object.keys(waiting).find((key) => Object.values(waiting[key]).some((value) => value > 0));
        if (!week) {
            write(storage, {});
            return;
        }
        const sent = Object.fromEntries(Object.entries(waiting[week])
            .filter(([name, value]) => COUNTERS.includes(name) && value > 0)
            .map(([name, value]) => [name, Math.min(value, MAX_STEP)]));
        if (Object.keys(sent).length) {
            await setDoc(doc(db, "bitStats", week), Object.fromEntries(Object.entries(sent).map(([name, value]) => [name, increment(value)])), { merge: true });
        }
        // Subtract what was sent: questions asked while it was on its way still wait.
        const rest = read(storage);
        const left = Object.fromEntries(Object.entries(rest[week] ?? {})
            .map(([name, value]) => [name, value - (sent[name] ?? 0)])
            .filter(([name, value]) => COUNTERS.includes(name) && value > 0));
        if (Object.keys(left).length) rest[week] = left;
        else delete rest[week];
        // If the device cannot note what was sent, stop: going on would send the same counts again
        // and again. They may be sent once more next time, which the counts allow for.
        if (!write(storage, rest)) return;
    }
});
