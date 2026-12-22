// Keeps recorded clips in IndexedDB on meet.google.com, so they survive a reload and never
// leave the machine. Two stores: "meta" holds the small list entries (name, length, size),
// "clips" holds the frames, so listing clips doesn't load hundreds of MB.

const DB_NAME = "loop-cam";
const DB_VERSION = 2;
const CLIPS = "clips";
const META = "meta";
// Version 1 kept a single clip under this key. It stays valid as an id.
const LEGACY_ID = "current";
const LEGACY_NAME = "My clip";

// What a clip takes on disk: its JPEG frames. The jump table and the rest are tiny next to them.
const clipBytes = (clip) => clip.frames.reduce((total, frame) => total + frame.size, 0);

export const describeMeta = (id, name, clip, createdAt) => ({
    id,
    name,
    createdAt,
    seconds: clip.frames.length / clip.fps,
    width: clip.width,
    height: clip.height,
    bytes: clipBytes(clip),
});

const request = (req) =>
    new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

const completion = (tx) =>
    new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });

// v1 → v2: add the meta store and list the old single clip in it.
const upgrade = (db, tx, oldVersion) => {
    if (oldVersion < 1) db.createObjectStore(CLIPS);
    if (oldVersion >= 2) return;
    const meta = db.createObjectStore(META, { keyPath: "id" });
    const legacy = tx.objectStore(CLIPS).get(LEGACY_ID);
    legacy.onsuccess = () => {
        if (legacy.result) meta.put(describeMeta(LEGACY_ID, LEGACY_NAME, legacy.result, Date.now()));
    };
};

const openDb = () => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => upgrade(req.result, req.transaction, event.oldVersion);
    return request(req);
};

// Runs action(clips, meta) in one transaction and resolves once it has committed.
const run = async (mode, action) => {
    const db = await openDb();
    try {
        const tx = db.transaction([CLIPS, META], mode);
        const result = action(tx.objectStore(CLIPS), tx.objectStore(META));
        await completion(tx);
        return result instanceof IDBRequest ? result.result : result;
    } finally {
        db.close();
    }
};

// Lists the clips. Entries saved before sizes were tracked get theirs worked out and stored here,
// once.
export const listClips = async () => {
    const entries = [];
    await run("readwrite", (clips, meta) => {
        const all = meta.getAll();
        all.onsuccess = () => {
            for (const entry of all.result) {
                entries.push(entry);
                if (entry.bytes != null) continue;
                const stored = clips.get(entry.id);
                stored.onsuccess = () => {
                    if (!stored.result) return;
                    entry.bytes = clipBytes(stored.result);
                    meta.put(entry);
                };
            }
        };
    });
    return entries.sort((a, b) => a.createdAt - b.createdAt);
};

export const loadClip = async (id) => (await run("readonly", (clips) => clips.get(id))) ?? null;

export const saveClip = (name, clip) =>
    run("readwrite", (clips, meta) => {
        const entry = describeMeta(crypto.randomUUID(), name, clip, Date.now());
        clips.put(clip, entry.id);
        meta.put(entry);
        return entry;
    });

export const renameClip = (id, name) =>
    run("readwrite", (_, meta) => {
        const entry = meta.get(id);
        entry.onsuccess = () => {
            if (entry.result) meta.put({ ...entry.result, name });
        };
    });

export const deleteClip = (id) =>
    run("readwrite", (clips, meta) => {
        clips.delete(id);
        meta.delete(id);
    });
