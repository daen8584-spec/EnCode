// Anonymous weekly counts of what students ask Bit, to see how often Bit fails to help and on which
// topics. Only counters are kept: no question text, code, file names or anything about the student.
// Counts wait on this device (one total per counter per week) and are added to bitStats/{week} when
// online. Nothing here imports Firebase: Firestore's functions come in as `fs`.

export const COUNTERS = [
    "topic_html", "topic_css", "topic_python", "topic_files", "topic_unknown",
    "source_vocabulary", "source_lesson", "source_finding", "source_fallback",
    "helped_vocabulary", "helped_lesson", "helped_finding", "helped_fallback",
    "notHelped_vocabulary", "notHelped_lesson", "notHelped_finding", "notHelped_fallback"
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

// Adds one to each counter for this week, on the device. Unknown names are ignored.
export function count(storage, counters, date = new Date()) {
    const waiting = read(storage);
    const week = weekOf(date);
    waiting[week] ??= {};
    for (const name of counters) if (COUNTERS.includes(name)) waiting[week][name] = Math.min((waiting[week][name] ?? 0) + 1, MAX_STEP);
    try {
        storage.setItem(KEY, JSON.stringify(waiting));
    } catch {} // counts are a nicety: a full device just skips them
}

export const countQuestion = (storage, { topic, source }, date) => count(storage, [`topic_${topic}`, `source_${source}`], date);
export const countFeedback = (storage, { source }, helped, date) => count(storage, [`${helped ? "helped" : "notHelped"}_${source}`], date);

// Adds what waits on this device to the account's weekly counters, one write per week, and forgets
// it once written. Fails quietly offline; the counts wait for the next time.
export async function sendCounts({ doc, setDoc, increment }, db, storage) {
    const waiting = read(storage);
    for (const [week, counters] of Object.entries(waiting)) {
        const sent = Object.fromEntries(Object.entries(counters)
            .filter(([name, value]) => COUNTERS.includes(name) && value > 0)
            .map(([name, value]) => [name, Math.min(value, MAX_STEP)]));
        if (Object.keys(sent).length) {
            const changes = Object.fromEntries(Object.entries(sent).map(([name, value]) => [name, increment(value)]));
            await setDoc(doc(db, "bitStats", week), changes, { merge: true });
        }
        // Subtract what was sent: questions asked while it was on its way still wait.
        const rest = read(storage);
        for (const [name, value] of Object.entries(sent)) rest[week][name] = (rest[week]?.[name] ?? 0) - value;
        rest[week] = Object.fromEntries(Object.entries(rest[week] ?? {}).filter(([, value]) => value > 0));
        if (!Object.keys(rest[week]).length) delete rest[week];
        try {
            storage.setItem(KEY, JSON.stringify(rest));
        } catch {}
    }
}
