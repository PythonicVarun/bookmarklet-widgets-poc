// Keeps the recorded clip in IndexedDB on meet.google.com, so it survives a reload and never
// leaves the machine.

const DB_NAME = "loop-cam";
const STORE = "clips";
const CLIP_KEY = "current";

const request = (req) =>
    new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

const openDb = () => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    return request(req);
};

const withStore = async (mode, action) => {
    const db = await openDb();
    try {
        return await request(action(db.transaction(STORE, mode).objectStore(STORE)));
    } finally {
        db.close();
    }
};

export const loadClip = async () => (await withStore("readonly", (store) => store.get(CLIP_KEY))) ?? null;
export const saveClip = (clip) => withStore("readwrite", (store) => store.put(clip, CLIP_KEY));
export const deleteClip = () => withStore("readwrite", (store) => store.delete(CLIP_KEY));
