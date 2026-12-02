// Estúdio Web projects saved on this device, one key per project, under the signed-in student,
// so students sharing a tablet each see only their own. `storage` is localStorage in the browser.
// A project deleted here stays (hidden) until the account has been told; see studio-sync.js.

const indexKey = (uid) => `encoder-studio:${uid}:projects`;
const projectKey = (uid, id) => `encoder-studio:${uid}:project:${id}`;

function readJson(storage, key, fallback) {
    try {
        return JSON.parse(storage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

const readIndex = (storage, uid) => readJson(storage, indexKey(uid), []);

// The projects to show, newest first: [{ id, name, updated }].
export const listProjects = (storage, uid) => readIndex(storage, uid)
    .filter((item) => !item.deleted)
    .sort((a, b) => b.updated - a.updated);

export const loadProject = (storage, uid, id) => readJson(storage, projectKey(uid, id), null);

// Throws when the device cannot store it (storage full or turned off).
export function saveProject(storage, uid, project) {
    storage.setItem(projectKey(uid, project.id), JSON.stringify(project));
    const others = readIndex(storage, uid).filter((item) => item.id !== project.id);
    const item = { id: project.id, name: project.name, updated: project.updated, ...(project.sync?.deleted && { deleted: true }) };
    storage.setItem(indexKey(uid), JSON.stringify([...others, item]));
}

// Removes a project from this device for good.
export function deleteProject(storage, uid, id) {
    storage.removeItem(projectKey(uid, id));
    storage.setItem(indexKey(uid), JSON.stringify(readIndex(storage, uid).filter((item) => item.id !== id)));
}

// The device as studio-sync.js reads and writes it.
export const deviceStore = (storage, uid) => ({
    ids: () => readIndex(storage, uid).map((item) => item.id),
    get: (id) => loadProject(storage, uid, id),
    put: (project) => saveProject(storage, uid, project),
    remove: (id) => deleteProject(storage, uid, id)
});
