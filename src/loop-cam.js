// bookmarklet: 🎥 Loop camera
// about: On meet.google.com. Record a short clip of yourself, then pick "Loop camera" in Meet's camera menu to send it on a natural-looking loop instead of the live camera.
import { createWidget } from "./widget-shell.js";
import { announceDeviceChange, installLoopDevice } from "./loop-cam/devices.js";
import { createPlayer, prepareClip } from "./loop-cam/player.js";
import { recordClip } from "./loop-cam/recorder.js";
import { deleteClip, loadClip, saveClip } from "./loop-cam/store.js";

// The camera patch and the clip live on window, so closing the widget (or clicking the
// bookmarklet again) doesn't pull the loop out from under a call that's using it.
const STATE_KEY = "__loopCam";
// Longer takes give the sequencer more matching frames to jump between, so repeats are rarer.
// 60 s at 720p is about 1,800 frames, 150-200 MB in IndexedDB.
const LENGTH_CHOICES = [15, 30, 60];
const COUNTDOWN_SECONDS = 3;
const RECORD_CONSTRAINTS = { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createLoopCam = () => {
    const state = { phase: "loading", seconds: LENGTH_CHOICES[0], countdown: 0, progress: 0, clip: null, player: null, camera: null, error: null };
    const listeners = new Set();
    const getRealCamera = installLoopDevice(() => state.player);

    const update = (changes) => {
        Object.assign(state, changes);
        listeners.forEach((listener) => listener());
    };

    const useClip = (raw) => {
        const clip = prepareClip(raw);
        update({ clip, player: createPlayer(clip), phase: "ready" });
        announceDeviceChange();
    };

    const countdown = async () => {
        for (let left = COUNTDOWN_SECONDS; left > 0; left--) {
            update({ phase: "countdown", countdown: left });
            await sleep(1000);
        }
    };

    const record = async () => {
        if (state.phase === "countdown" || state.phase === "recording") return;
        const previousPhase = state.phase;
        const { seconds } = state;
        let camera = null;
        try {
            camera = await getRealCamera(RECORD_CONSTRAINTS);
            update({ camera, error: null });
            await countdown();
            update({ phase: "recording", progress: 0 });
            const raw = await recordClip(camera.getVideoTracks()[0], {
                durationMs: seconds * 1000,
                // Per second, not per frame, or the widget redraws 30 times a second.
                onProgress: (progress) => {
                    if (Math.floor(progress * seconds) !== Math.floor(state.progress * seconds)) update({ progress });
                },
            });
            update({ phase: "processing" });
            await saveClip(raw);
            useClip(raw);
        } catch (error) {
            console.error("[loop-cam] recording failed", error);
            update({ phase: previousPhase, error: `Recording failed: ${error.message}` });
        } finally {
            camera?.getTracks().forEach((track) => track.stop());
            update({ camera: null });
        }
    };

    const remove = async () => {
        await deleteClip();
        update({ clip: null, player: null, phase: "empty" });
        announceDeviceChange();
    };

    const load = async () => {
        try {
            const raw = await loadClip();
            if (raw) useClip(raw);
            else update({ phase: "empty" });
        } catch (error) {
            console.error("[loop-cam] could not load the saved clip", error);
            update({ phase: "empty", error: `Could not load the saved clip: ${error.message}` });
        }
    };

    load();
    return {
        state,
        record,
        remove,
        setLength: (seconds) => update({ seconds }),
        listen: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};

const loopCam = (window[STATE_KEY] ??= createLoopCam());

const describeClip = ({ frames, fps, width, height }) =>
    `${(frames.length / fps).toFixed(1)} s, ${Math.round(fps)} fps, ${width}×${height}`;

const statusLines = (state) => {
    switch (state.phase) {
        case "loading":
            return ["Loading the saved clip…"];
        case "empty":
            return [
                `No clip yet. Record ${state.seconds} s of yourself as you'd normally sit in a call:`,
                "look at the screen, blink, small nods. No talking, no leaving the frame.",
            ];
        case "countdown":
            return [`Recording in ${state.countdown}…`];
        case "recording":
            return [`Recording… ${Math.ceil(state.seconds * (1 - state.progress))} s left`];
        case "processing":
            return ["Finding the frames that match…"];
        default:
            return [
                `Clip: ${describeClip(state.clip)}.`,
                "In Meet, open the ⌄ next to the camera button and pick “Loop camera”. Pick your real camera to switch back.",
            ];
    }
};

// Buttons, not a <select>: the body redraws every couple of seconds and would close an open list.
const lengthButton = (h, seconds, state, busy) => {
    const selected = state.seconds === seconds;
    const button = h(
        "button",
        { class: "bmw-badge", "data-tone": selected && "accent", "aria-pressed": String(selected), disabled: busy, onclick: () => loopCam.setLength(seconds) },
        `${seconds} s`,
    );
    Object.assign(button.style, { background: "transparent", font: "inherit", fontSize: "11px", cursor: busy ? "default" : "pointer" });
    return button;
};

const render = (state, { h }) => {
    const busy = ["loading", "countdown", "recording", "processing"].includes(state.phase);
    const sending = state.player?.inUse() ?? false;
    return [
        h(
            "section",
            {},
            h("p", { class: "bmw-section-title" }, "Status"),
            h("span", { class: "bmw-badge", "data-tone": sending ? "up" : "accent" }, sending ? "Meet is using the loop" : state.phase),
            ...statusLines(state).map((line) => h("p", { class: "bmw-muted" }, line)),
            state.error && h("p", { class: "bmw-down" }, state.error),
        ),
        h(
            "div",
            { class: "bmw-form", role: "group", "aria-label": "Clip length" },
            LENGTH_CHOICES.map((seconds) => lengthButton(h, seconds, state, busy)),
        ),
        h(
            "div",
            { class: "bmw-form" },
            h(
                "button",
                { class: "bmw-button", disabled: busy, onclick: () => loopCam.record() },
                `${state.clip ? "Re-record" : "Record"} ${state.seconds} s`,
            ),
            state.clip &&
                h(
                    "button",
                    { class: "bmw-button", disabled: busy, onclick: () => loopCam.remove().catch((error) => console.error("[loop-cam] delete failed", error)) },
                    "Delete clip",
                ),
        ),
    ];
};

// The preview shows the camera while recording and the loop once there's a clip.
const createPreview = (h) => {
    const video = h("video", { autoplay: true, muted: true, playsinline: true });
    Object.assign(video.style, { width: "100%", borderRadius: "8px", background: "#000", display: "block" });
    let loopTrack = null;
    let shownPlayer = null;

    const stopLoop = () => {
        loopTrack?.stop();
        loopTrack = null;
        shownPlayer = null;
    };

    const sync = () => {
        const { camera, player } = loopCam.state;
        if (camera) {
            stopLoop();
            if (video.srcObject !== camera) video.srcObject = camera;
            return;
        }
        if (player !== shownPlayer) {
            stopLoop();
            shownPlayer = player;
            loopTrack = player?.createTrack({ preview: true }) ?? null;
            video.srcObject = loopTrack ? new MediaStream([loopTrack]) : null;
        }
    };

    return { video, sync, stop: stopLoop };
};

let preview = null;

createWidget({
    id: "loop-cam",
    title: "Loop camera",
    intervalMs: 2000,
    host: /^meet\.google\.com$/,
    homeUrl: "https://meet.google.com",
    fetchState: async () => loopCam.state,
    render,
    footer: ({ h }) => {
        preview = createPreview(h);
        preview.sync();
        return preview.video;
    },
    subscribe: (onChange) => {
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
