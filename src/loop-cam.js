// bookmarklet: 🎥 Loop camera
// about: On meet.google.com. Record short named clips of yourself, then pick "Loop camera" in Meet's camera menu to send one on a natural-looking loop instead of the live camera.
import { createWidget } from "./widget-shell.js";
import { announceDeviceChange, installLoopDevice } from "./loop-cam/devices.js";
import { createPlayer, prepareClip } from "./loop-cam/player.js";
import { recordClip } from "./loop-cam/recorder.js";
import { deleteClip, listClips, loadClip, renameClip, saveClip } from "./loop-cam/store.js";

// The camera patch and the clips live on window, so closing the widget (or clicking the
// bookmarklet again) doesn't pull the loop out from under a call that's using it.
const STATE_KEY = "__loopCam";
const ACTIVE_KEY = "loop-cam:active";
// Longer takes give the sequencer more matching frames to jump between, so repeats are rarer.
// 60 s at 720p is about 1,800 frames, 150-200 MB in IndexedDB.
const LENGTH_CHOICES = [15, 30, 60];
const COUNTDOWN_SECONDS = 3;
const DELETE_CONFIRM_MS = 4000;
const RECORD_CONSTRAINTS = { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } };
const BUSY_PHASES = ["loading", "countdown", "recording", "processing"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createLoopCam = () => {
    const state = {
        phase: "loading",
        seconds: LENGTH_CHOICES[0],
        countdown: 0,
        progress: 0,
        clips: [],
        activeId: null,
        switchingTo: null,
        camera: null,
        error: null,
        newName: "", // typed into the name box, kept here so a redraw doesn't lose it
        renaming: null, // { id, draft }
        confirmDelete: null, // id waiting for a second click
    };
    const listeners = new Set();
    const update = (changes) => {
        Object.assign(state, changes);
        listeners.forEach((listener) => listener());
    };
    const player = createPlayer({ onUseChange: () => update({}) });
    const getRealCamera = installLoopDevice(() => (player.settings ? player : null));

    // Runs an action and shows its error in the widget instead of losing it.
    const guard = async (label, action) => {
        try {
            await action();
        } catch (error) {
            console.error(`[loop-cam] ${label}`, error);
            update({ error: `${label}: ${error.message}` });
        }
    };

    // Plays a clip and makes "Loop camera" appear in Meet's menu if it wasn't there yet.
    const play = (id, clip) => {
        const wasListed = Boolean(player.settings);
        player.setClip(clip);
        if (id) localStorage.setItem(ACTIVE_KEY, id);
        else localStorage.removeItem(ACTIVE_KEY);
        update({ activeId: id, switchingTo: null });
        if (wasListed !== Boolean(clip)) announceDeviceChange();
    };

    const activate = (id) =>
        guard("Could not load the clip", async () => {
            if (id === state.activeId || state.switchingTo) return;
            update({ switchingTo: id, error: null });
            try {
                const stored = await loadClip(id);
                if (!stored) throw new Error("it's missing from storage");
                play(id, prepareClip(stored));
            } finally {
                update({ switchingTo: null });
            }
        });

    const countdown = async () => {
        for (let left = COUNTDOWN_SECONDS; left > 0; left--) {
            update({ phase: "countdown", countdown: left });
            await sleep(1000);
        }
    };

    const captureClip = async (seconds) => {
        const camera = await getRealCamera(RECORD_CONSTRAINTS);
        try {
            update({ camera, error: null });
            await countdown();
            update({ phase: "recording", progress: 0 });
            return await recordClip(camera.getVideoTracks()[0], {
                durationMs: seconds * 1000,
                // Per second, not per frame, or the widget redraws 30 times a second.
                onProgress: (progress) => {
                    if (Math.floor(progress * seconds) !== Math.floor(state.progress * seconds)) update({ progress });
                },
            });
        } finally {
            camera.getTracks().forEach((track) => track.stop());
            update({ camera: null });
        }
    };

    const record = () => {
        if (BUSY_PHASES.includes(state.phase)) return Promise.resolve();
        const name = state.newName.trim() || `Clip ${state.clips.length + 1}`;
        return guard("Recording failed", async () => {
            try {
                const raw = await captureClip(state.seconds);
                update({ phase: "processing" });
                const clip = prepareClip(raw);
                const entry = await saveClip(name, clip);
                update({ clips: [...state.clips, entry], newName: "" });
                play(entry.id, clip);
            } finally {
                update({ phase: "idle" });
            }
        });
    };

    const rename = (id, name) =>
        guard("Could not rename the clip", async () => {
            const trimmed = name.trim();
            update({ renaming: null });
            if (!trimmed) return;
            await renameClip(id, trimmed);
            update({ clips: state.clips.map((clip) => (clip.id === id ? { ...clip, name: trimmed } : clip)) });
        });

    // First click arms it, second click within a few seconds deletes. Deleting can't be undone.
    let disarmTimer = 0;
    const remove = (id) =>
        guard("Could not delete the clip", async () => {
            clearTimeout(disarmTimer);
            if (state.confirmDelete !== id) {
                update({ confirmDelete: id });
                disarmTimer = setTimeout(() => update({ confirmDelete: null }), DELETE_CONFIRM_MS);
                return;
            }
            update({ confirmDelete: null });
            await deleteClip(id);
            const clips = state.clips.filter((clip) => clip.id !== id);
            update({ clips });
            if (id !== state.activeId) return;
            play(null, null);
            if (clips.length) await activate(clips[clips.length - 1].id);
        });

    const load = () =>
        guard("Could not load your clips", async () => {
            try {
                const clips = await listClips();
                update({ clips });
                const saved = localStorage.getItem(ACTIVE_KEY);
                const start = clips.find((clip) => clip.id === saved) ?? clips[clips.length - 1];
                if (start) await activate(start.id);
            } finally {
                update({ phase: "idle" });
            }
        });

    load();
    return {
        state,
        player,
        update,
        record,
        activate,
        rename,
        remove,
        listen: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};

const loopCam = (window[STATE_KEY] ??= createLoopCam());

const formatSeconds = (seconds) => `${Math.round(seconds)} s`;

const TIPS = "Sit the way you do in a call: eyes on the screen, blink, small nods. No talking.";
const HOW_TO_USE = "In Meet, open ⌄ next to the camera button and pick “Loop camera”. Click a clip to switch, even mid-call.";

// What's happening right now: a hint when idle, a badge and progress bar while recording.
const statusArea = (h, state) => {
    if (state.phase === "countdown") return h("span", { class: "bmw-badge", "data-tone": "accent" }, `Starting in ${state.countdown}…`);
    if (state.phase === "processing") return h("span", { class: "bmw-badge", "data-tone": "accent" }, "Matching frames…");
    if (state.phase === "recording") {
        const bar = h("span");
        bar.style.width = `${Math.round(state.progress * 100)}%`;
        return [
            h("span", { class: "bmw-badge", "data-tone": "down" }, `● Recording, ${Math.ceil(state.seconds * (1 - state.progress))} s left`),
            h("div", { class: "bmw-progress", role: "progressbar", "aria-valuenow": Math.round(state.progress * 100) }, bar),
        ];
    }
    if (state.phase === "loading") return h("p", { class: "bmw-hint" }, "Loading your clips…");
    return h("p", { class: "bmw-hint" }, state.clips.length ? HOW_TO_USE : TIPS);
};

// Buttons, not a <select>: the body redraws on every change and would close an open list.
const lengthPicker = (h, state, busy) =>
    h(
        "div",
        { class: "bmw-segmented", role: "group", "aria-label": "Clip length" },
        LENGTH_CHOICES.map((seconds) =>
            h(
                "button",
                { "aria-pressed": String(state.seconds === seconds), disabled: busy, onclick: () => loopCam.update({ seconds }) },
                formatSeconds(seconds),
            ),
        ),
    );

const recordCard = (h, state, busy) =>
    h(
        "section",
        { class: "bmw-list" },
        h("p", { class: "bmw-section-title" }, "New clip"),
        h("input", {
            class: "bmw-input",
            placeholder: `Name (Clip ${state.clips.length + 1})`,
            "aria-label": "Name for the new clip",
            value: state.newName,
            maxlength: 60,
            disabled: busy,
            oninput: (event) => {
                state.newName = event.target.value;
            },
            onkeydown: (event) => event.key === "Enter" && loopCam.record(),
        }),
        h(
            "div",
            { class: "bmw-form" },
            lengthPicker(h, state, busy),
            h("span", { class: "bmw-spacer" }),
            h("button", { class: "bmw-button", disabled: busy, onclick: () => loopCam.record() }, "● Record"),
        ),
        statusArea(h, state),
        state.error && h("p", { class: "bmw-hint bmw-down" }, state.error),
    );

const renameRow = (h, clip, state) => {
    const input = h("input", {
        class: "bmw-input",
        value: state.renaming.draft,
        maxlength: 60,
        "aria-label": `New name for ${clip.name}`,
        oninput: (event) => {
            state.renaming.draft = event.target.value;
        },
        onkeydown: (event) => {
            if (event.key === "Enter") loopCam.rename(clip.id, state.renaming.draft);
            if (event.key === "Escape") loopCam.update({ renaming: null });
        },
    });
    // Runs after the shell has put the new body in place.
    queueMicrotask(() => {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
    });
    return h(
        "li",
        { class: "bmw-form" },
        input,
        h("button", { class: "bmw-button", onclick: () => loopCam.rename(clip.id, state.renaming.draft) }, "Save"),
        h("button", { class: "bmw-small", onclick: () => loopCam.update({ renaming: null }) }, "Cancel"),
    );
};

const clipTag = (clip, state) => {
    if (clip.id === state.switchingTo) return { text: "loading…", tone: "accent" };
    if (clip.id !== state.activeId) return null;
    return loopCam.player.inUse() ? { text: "live in Meet", tone: "up" } : { text: "active", tone: "accent" };
};

const clipRow = (h, clip, state, busy) => {
    const tag = clipTag(clip, state);
    const confirming = clip.id === state.confirmDelete;
    return h(
        "li",
        { class: "bmw-item" },
        h(
            "button",
            { class: "bmw-row", "aria-pressed": String(clip.id === state.activeId), disabled: busy, onclick: () => loopCam.activate(clip.id) },
            h(
                "span",
                { class: "bmw-row-main" },
                clip.name,
                h("span", { class: "bmw-sub" }, `${formatSeconds(clip.seconds)} · ${clip.width}×${clip.height}`),
            ),
            tag && h("span", { class: "bmw-badge", "data-tone": tag.tone }, tag.text),
        ),
        h("button", { class: "bmw-icon", title: "Rename", "aria-label": `Rename ${clip.name}`, disabled: busy, onclick: () => loopCam.update({ renaming: { id: clip.id, draft: clip.name } }) }, "✎"),
        confirming
            ? h("button", { class: "bmw-small", "data-tone": "down", "aria-label": `Confirm deleting ${clip.name}`, onclick: () => loopCam.remove(clip.id) }, "Delete?")
            : h("button", { class: "bmw-icon", title: "Delete", "aria-label": `Delete ${clip.name}`, disabled: busy, onclick: () => loopCam.remove(clip.id) }, "✕"),
    );
};

const clipList = (h, state, busy) =>
    state.clips.length > 0 &&
    h(
        "section",
        {},
        h("p", { class: "bmw-section-title" }, `Clips (${state.clips.length})`),
        h(
            "ul",
            { class: "bmw-list" },
            state.clips.map((clip) => (state.renaming?.id === clip.id ? renameRow(h, clip, state) : clipRow(h, clip, state, busy))),
        ),
    );

const render = (state, { h }) => {
    const busy = BUSY_PHASES.includes(state.phase);
    return [recordCard(h, state, busy), clipList(h, state, busy)];
};

// The preview shows the camera while recording and the active clip the rest of the time, and
// stays out of the way while there's nothing to show.
const createPreview = (h) => {
    const video = h("video", { autoplay: true, muted: true, playsinline: true, "aria-label": "Preview" });
    Object.assign(video.style, { display: "block", width: "100%", aspectRatio: "16 / 9", objectFit: "cover", borderRadius: "8px", background: "#000" });
    const loopTrack = loopCam.player.createTrack({ preview: true });
    const loopStream = new MediaStream([loopTrack]);

    const sync = () => {
        const { camera } = loopCam.state;
        const wanted = camera ?? loopStream;
        if (video.srcObject !== wanted) video.srcObject = wanted;
        // Mirrored while recording, like a selfie view; the loop plays as Meet will send it.
        video.style.transform = camera ? "scaleX(-1)" : "";
        video.parentElement?.toggleAttribute("hidden", !camera && !loopCam.player.settings);
    };

    return { video, sync, stop: () => loopTrack.stop() };
};

let preview = null;

createWidget({
    id: "loop-cam",
    title: "Loop camera",
    // Redraws come from state changes; this slow poll is only a fallback.
    intervalMs: 60_000,
    host: /^meet\.google\.com$/,
    homeUrl: "https://meet.google.com",
    switchable: true,
    fetchState: async () => loopCam.state,
    render,
    footer: ({ h }) => {
        preview = createPreview(h);
        return preview.video;
    },
    subscribe: (onChange) => {
        // The footer is attached by now, so the first sync can hide it.
        preview?.sync();
        const stopListening = loopCam.listen(() => {
            preview?.sync();
            onChange();
        });
        return () => {
            stopListening();
            preview?.stop();
        };
    },
});
