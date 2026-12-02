// Estúdio Web projects saved on this device, one key per project, under the signed-in student,
// so students sharing a tablet each see only their own. `storage` is localStorage in the browser.

const indexKey = (uid) => `encoder-studio:${uid}:projects`;
const projectKey = (uid, id) => `encoder-studio:${uid}:project:${id}`;

function readJson(storage, key, fallback) {
    try {
        return JSON.parse(storage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

// Newest first: [{ id, name, updated }].
export const listProjects = (storage, uid) =>
    readJson(storage, indexKey(uid), []).sort((a, b) => b.updated - a.updated);

export const loadProject = (storage, uid, id) => readJson(storage, projectKey(uid, id), null);

// Throws when the device cannot store it (storage full or turned off).
export function saveProject(storage, uid, project) {
    storage.setItem(projectKey(uid, project.id), JSON.stringify(project));
    const others = listProjects(storage, uid).filter((item) => item.id !== project.id);
    storage.setItem(indexKey(uid), JSON.stringify([...others, { id: project.id, name: project.name, updated: project.updated }]));
}

export function deleteProject(storage, uid, id) {
    storage.removeItem(projectKey(uid, id));
    storage.setItem(indexKey(uid), JSON.stringify(listProjects(storage, uid).filter((item) => item.id !== id)));
}
