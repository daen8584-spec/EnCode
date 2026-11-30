// How a student's progress changes, and the Firestore writes that apply each change once.
// Nothing here imports Firebase: the writes take the functions they use as `fs` ({ doc, runTransaction }),
// so the tests can run the same code on the emulator with the npm build of the SDK.

export const DEFAULTS = { xp: 0, streak: 0, lastPlayed: "", completedLessons: [], mistakes: [], photoUrl: "" };

// YYYY-MM-DD in the user's time zone, so streaks follow their calendar day.
export const localDate = (date = new Date()) => date.toLocaleDateString("en-CA");

// Noon avoids skipping or repeating a day when the clocks change.
const dayBefore = (date) => {
    const day = new Date(`${date}T12:00:00`);
    day.setDate(day.getDate() - 1);
    return localDate(day);
};

export function currentStreak({ streak, lastPlayed }) {
    const today = localDate();
    return lastPlayed === today || lastPlayed === dayBefore(today) ? streak : 0;
}

// Today's counters drive the daily mission. The mission is picked once per day and kept with them.
const MISSION_POOL = ["xp", "lessons", "review"];

export function todayCounts(data) {
    const date = localDate();
    if (data.today?.date === date) return data.today;
    const seed = [...date].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    const mission = data.completedLessons.length ? MISSION_POOL[seed % MISSION_POOL.length] : "first";
    return { date, mission, xp: 0, lessons: 0, reviews: 0 };
}

export function afterSession(data, { lessonId, xp }) {
    const counts = todayCounts(data);
    return { ...counts, xp: counts.xp + xp, lessons: counts.lessons + (lessonId ? 1 : 0), reviews: counts.reviews + (lessonId ? 0 : 1) };
}

// What one finished lesson or review changes. `missed` exercises join the review list;
// `passed` ones (right on the first try) leave it. `date` is the day it was played, which
// matters when a session is saved late, after the student was offline.
export function sessionChanges(data, { lessonId, xp, missed, passed, date }) {
    const older = data.lastPlayed > date;
    const streak = older || data.lastPlayed === date ? data.streak
        : data.lastPlayed === dayBefore(date) ? data.streak + 1
        : 1;
    return {
        xp: data.xp + xp,
        streak,
        lastPlayed: older ? data.lastPlayed : date,
        mistakes: [...new Set([...data.mistakes, ...missed])].filter((id) => !passed.includes(id)),
        ...(date === localDate() && { today: afterSession(data, { lessonId, xp }) }),
        ...(lessonId && { completedLessons: [...new Set([...data.completedLessons, lessonId])] })
    };
}

// When two transactions race, the rules can check the loser's write against data that changed after it
// read it (say, less XP than the document now has) and refuse it as permission-denied instead of asking
// for a retry. Running it again reads fresh data. A write the rules really refuse is refused every time.
async function retryRefused(run, attempts = 3) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run();
        } catch (error) {
            if (error.code !== "permission-denied" || attempt === attempts) throw error;
            await new Promise((resolve) => setTimeout(resolve, 100 + Math.random() * 200));
        }
    }
}

// Applies one finished session. Its id gets a receipt in users/{uid}/results in the same
// transaction, so sending it again (after a lost reply or a closed tab) changes nothing.
// Resolves to false when the session was already saved.
export const applySession = ({ doc, runTransaction }, db, uid, session) => retryRefused(() => runTransaction(db, async (transaction) => {
    const ref = doc(db, "users", uid);
    const receipt = doc(db, "users", uid, "results", session.id);
    const snapshot = await transaction.get(ref);
    if ((await transaction.get(receipt)).exists()) return false;
    transaction.set(ref, sessionChanges({ ...DEFAULTS, ...snapshot.data() }, session), { merge: true });
    transaction.set(receipt, { date: session.date });
    return true;
}));

// Opens the daily chest once per day, even with the dashboard open in two tabs.
// `date` and `reward` are picked by the caller, so a retried transaction keeps them.
// Resolves to the reward, or null when the chest was already opened that day.
export const claimChest = ({ doc, runTransaction }, db, uid, { date, reward }) => retryRefused(() => runTransaction(db, async (transaction) => {
    const ref = doc(db, "users", uid);
    const snapshot = await transaction.get(ref);
    const data = { ...DEFAULTS, ...snapshot.data() };
    if (data.chestOpened === date) return null;
    transaction.set(ref, { xp: data.xp + reward, chestOpened: date }, { merge: true });
    return reward;
}));
