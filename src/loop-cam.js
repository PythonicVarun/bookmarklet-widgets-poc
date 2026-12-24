// bookmarklet: 🎥 Loop camera
// about: On meet.google.com. Pick "Loop camera" in Meet's camera menu once, then switch from the widget between your live camera and short recorded clips of yourself.
// added: 2026-12-22
// updated: 2026-12-23
import { createWidget } from "./widget-shell.js";
import { openCameraSource } from "./loop-cam/camera.js";
import { announceDeviceChange, installLoopDevice } from "./loop-cam/devices.js";
import { micIsOn, muteMic, watchMic } from "./loop-cam/mic.js";
import {
    createCardSource,
    DEFAULT_CARD,
    PRESETS,
    THEMES,
    TIMER_MINUTES,
    themeById,
} from "./loop-cam/card.js";
import {
    createClipSource,
    createPlayer,
    prepareClip,
} from "./loop-cam/player.js";
import { recordClip } from "./loop-cam/recorder.js";
import {
    deleteClip,
    listClips,
    loadClip,
    renameClip,
    saveClip,
} from "./loop-cam/store.js";

// The camera patch and the clips live on window, so closing the widget (or clicking the
// bookmarklet again) doesn't pull the loop out from under a call that's using it.
const STATE_KEY = "__loopCam";
const ACTIVE_KEY = "loop-cam:active";
const CARD_KEY = "loop-cam:card";
const SAVED_TEXTS_KEY = "loop-cam:saved-texts";
const CROSSFADE_KEY = "loop-cam:crossfade";
const MAX_SAVED_TEXTS = 20;
// activeId for the text card; clip ids are UUIDs (or "current"), so they never clash.
const CARD_ID = "card";
const LIVE_ID = "live";
// The text card is parked for now: this release sends video only. Its code stays in place;
// set this to true to bring the "Text card" tab back.
const TEXT_CARD_ENABLED = false;
// Longer takes give the sequencer more matching frames to jump between, so repeats are rarer.
// 60 s at 720p is about 1,800 frames, 150-200 MB in IndexedDB.
const LENGTH_CHOICES = [15, 30, 60];
const COUNTDOWN_SECONDS = 3;
const DELETE_CONFIRM_MS = 4000;
const RECORD_CONSTRAINTS = {
    video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
    },
};
const BUSY_PHASES = ["loading", "countdown", "recording", "processing"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A JSON value from localStorage, or the fallback when it's missing or unreadable.
const loadSetting = (key, fallback) => {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch (error) {
        console.warn(
            `[loop-cam] ${key} is unreadable, using the default`,
            error,
        );
        return fallback;
    }
};

const loadCard = () => ({ ...DEFAULT_CARD, ...loadSetting(CARD_KEY, {}) });

const loadSavedTexts = () => {
    const saved = loadSetting(SAVED_TEXTS_KEY, []);
    return Array.isArray(saved)
        ? saved.filter((entry) => typeof entry === "string")
        : [];
};

const createLoopCam = () => {
    const state = {
        phase: "loading",
        tab: "clips", // "clips" | "card"
        card: loadCard(), // { title, subtitle, theme, timer }
        savedTexts: loadSavedTexts(), // the user's own card texts, shown after PRESETS
        crossfade: loadSetting(CROSSFADE_KEY, false) === true, // dissolve on switches; off unless turned on
        seconds: LENGTH_CHOICES[0],
        countdown: 0,
        progress: 0,
        clips: [],
        activeId: null,
        switchingTo: null,
        camera: null,
        error: null,
        newName: "", // typed into the name box, kept here so a redraw doesn't lose it
        customMinutes: "", // typed into the custom countdown box, same reason
        renaming: null, // { id, draft }
        confirmDelete: null, // id waiting for a second click
    };
    const listeners = new Set();
    const update = (changes) => {
        Object.assign(state, changes);
        listeners.forEach((listener) => listener());
    };
    const player = createPlayer({ onUseChange: () => update({}) });
    player.setCrossfade(state.crossfade);
    const { getRealCamera, lastRealVideo } = installLoopDevice(() =>
        player.settings ? player : null,
    );
    // The open real camera while live is showing; closed (light off) whenever something else is.
    let liveSource = null;
    // drawCardThumb is defined further down; it's only called once the countdown ticks.
    const cardSource = createCardSource(state.card, {
        onTick: () => drawCardThumb(),
    });

    // Runs an action and shows its error in the widget instead of losing it.
    const guard = async (label, action) => {
        try {
            await action();
        } catch (error) {
            console.error(`[loop-cam] ${label}`, error);
            update({ error: `${label}: ${error.message}` });
        }
    };

    // Sends a source (a clip or the card) and makes "Loop camera" appear in Meet's menu if it
    // wasn't there yet.
    const play = (id, source) => {
        const wasListed = Boolean(player.settings);
        player.setSource(source);
        if (id !== LIVE_ID && liveSource) {
            liveSource.stop();
            liveSource = null;
        }
        if (id) localStorage.setItem(ACTIVE_KEY, id);
        else localStorage.removeItem(ACTIVE_KEY);
        update({ activeId: id, switchingTo: null });
        if (wasListed !== Boolean(source)) announceDeviceChange();
    };

    const showCard = () => play(CARD_ID, cardSource);

    const setCrossfade = (on) => {
        localStorage.setItem(CROSSFADE_KEY, JSON.stringify(on));
        player.setCrossfade(on);
        update({ crossfade: on });
    };

    // Switches to the real camera, the one Meet last used. The previous source keeps playing
    // until the camera's first frame is in, so the switch has no blank.
    const goLive = () =>
        guard("Could not open your camera", async () => {
            if (state.activeId === LIVE_ID || state.switchingTo) return;
            update({ switchingTo: LIVE_ID, error: null });
            try {
                const source = await openCameraSource(
                    getRealCamera,
                    lastRealVideo() ?? RECORD_CONSTRAINTS.video,
                );
                // Something else was picked while the camera was opening: that choice wins.
                if (state.switchingTo !== LIVE_ID) {
                    source.stop();
                    return;
                }
                liveSource = source;
                play(LIVE_ID, liveSource);
            } finally {
                update({ switchingTo: null });
            }
        });

    // Changes the card, live. redraw: false for typing, so the input being typed in isn't
    // rebuilt under the cursor; the card itself still updates on every key.
    const editCard = (changes, { redraw = true } = {}) => {
        Object.assign(state.card, changes);
        localStorage.setItem(CARD_KEY, JSON.stringify(state.card));
        cardSource.update(state.card);
        if (redraw) update({});
    };

    const storeSavedTexts = (savedTexts) => {
        localStorage.setItem(SAVED_TEXTS_KEY, JSON.stringify(savedTexts));
        update({ savedTexts });
    };

    // Keeps the card's current text as a chip. Blank text and repeats are ignored.
    const saveText = () => {
        const title = state.card.title.trim();
        if (
            !title ||
            PRESETS.includes(title) ||
            state.savedTexts.includes(title)
        )
            return;
        storeSavedTexts([...state.savedTexts, title].slice(-MAX_SAVED_TEXTS));
    };

    const forgetText = (title) =>
        storeSavedTexts(state.savedTexts.filter((entry) => entry !== title));

    // Starts (or restarts) the card's countdown, or clears it with 0.
    const setTimer = (minutes) =>
        editCard({
            timer: minutes
                ? { minutes, until: Date.now() + minutes * 60_000 }
                : null,
        });

    const activate = (id) =>
        guard("Could not load the clip", async () => {
            if (id === state.activeId || state.switchingTo) return;
            update({ switchingTo: id, error: null });
            try {
                const stored = await loadClip(id);
                if (!stored) throw new Error("it's missing from storage");
                play(id, createClipSource(prepareClip(stored)));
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
                    if (
                        Math.floor(progress * seconds) !==
                        Math.floor(state.progress * seconds)
                    )
                        update({ progress });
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
                play(entry.id, createClipSource(clip));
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
            update({
                clips: state.clips.map((clip) =>
                    clip.id === id ? { ...clip, name: trimmed } : clip,
                ),
            });
        });

    // First click arms it, second click within a few seconds deletes. Deleting can't be undone.
    let disarmTimer = 0;
    const remove = (id) =>
        guard("Could not delete the clip", async () => {
            clearTimeout(disarmTimer);
            if (state.confirmDelete !== id) {
                update({ confirmDelete: id });
                disarmTimer = setTimeout(
                    () => update({ confirmDelete: null }),
                    DELETE_CONFIRM_MS,
                );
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
                if (saved === CARD_ID && TEXT_CARD_ENABLED) {
                    showCard();
                    update({ tab: "card" });
                    return;
                }
                if (saved === LIVE_ID) {
                    await goLive();
                    return;
                }
                const start =
                    clips.find((clip) => clip.id === saved) ??
                    clips[clips.length - 1];
                if (start) await activate(start.id);
            } finally {
                update({ phase: "idle" });
            }
        });

    load();
    // Redraws when Meet's mic flips, for the warning below. Lives as long as the page, like the rest.
    watchMic(() => update({}));
    return {
        state,
        player,
        update,
        cardSource,
        record,
        activate,
        showCard,
        goLive,
        setCrossfade,
        editCard,
        setTimer,
        saveText,
        forgetText,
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

const BYTE_UNITS = ["KB", "MB", "GB"];
// 834 KB, 4.2 MB, 148 MB: one decimal below 10, whole numbers above.
const formatBytes = (bytes) => {
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${BYTE_UNITS[unit]}`;
};

const totalBytes = (clips) =>
    clips.reduce((total, clip) => total + (clip.bytes ?? 0), 0);

const TIPS =
    "Sit the way you do in a call: eyes on the screen, blink, small nods. No talking.";
const MIRROR_NOTE =
    "Text looks reversed in your own Meet preview because Meet mirrors your self-view. Everyone else sees it the right way round.";
const HOW_TO_USE = TEXT_CARD_ENABLED
    ? "In Meet, open ⌄ next to the camera button and pick “Loop camera” once. Then switch here between live, a clip or the card, even mid-call."
    : "In Meet, open ⌄ next to the camera button and pick “Loop camera” once. Then switch here between live and a clip, even mid-call.";

// What's happening right now: a hint when idle, a badge and progress bar while recording.
const statusArea = (h, state) => {
    if (state.phase === "countdown")
        return h(
            "span",
            { class: "bmw-badge", "data-tone": "accent" },
            `Starting in ${state.countdown}…`,
        );
    if (state.phase === "processing")
        return h(
            "span",
            { class: "bmw-badge", "data-tone": "accent" },
            "Matching frames…",
        );
    if (state.phase === "recording") {
        const bar = h("span");
        bar.style.width = `${Math.round(state.progress * 100)}%`;
        return [
            h(
                "span",
                { class: "bmw-badge", "data-tone": "down" },
                `● Recording, ${Math.ceil(state.seconds * (1 - state.progress))} s left`,
            ),
            h(
                "div",
                {
                    class: "bmw-progress",
                    role: "progressbar",
                    "aria-valuenow": Math.round(state.progress * 100),
                },
                bar,
            ),
        ];
    }
    if (state.phase === "loading")
        return h("p", { class: "bmw-hint" }, "Loading your clips…");
    return h(
        "p",
        { class: "bmw-hint" },
        state.clips.length ? HOW_TO_USE : TIPS,
    );
};

// Buttons, not a <select>: the body redraws on every change and would close an open list.
const lengthPicker = (h, state, busy) =>
    h(
        "div",
        { class: "bmw-segmented", role: "group", "aria-label": "Clip length" },
        LENGTH_CHOICES.map((seconds) =>
            h(
                "button",
                {
                    "aria-pressed": String(state.seconds === seconds),
                    disabled: busy,
                    onclick: () => loopCam.update({ seconds }),
                },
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
            h(
                "button",
                {
                    class: "bmw-button",
                    disabled: busy,
                    onclick: () => loopCam.record(),
                },
                "● Record",
            ),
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
            if (event.key === "Enter")
                loopCam.rename(clip.id, state.renaming.draft);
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
        h(
            "button",
            {
                class: "bmw-button",
                onclick: () => loopCam.rename(clip.id, state.renaming.draft),
            },
            "Save",
        ),
        h(
            "button",
            {
                class: "bmw-small",
                onclick: () => loopCam.update({ renaming: null }),
            },
            "Cancel",
        ),
    );
};

const clipTag = (clip, state) => {
    if (clip.id === state.switchingTo)
        return { text: "loading…", tone: "accent" };
    if (clip.id !== state.activeId) return null;
    return { text: "showing", tone: "accent" };
};

const clipRow = (h, clip, state, busy) => {
    const tag = clipTag(clip, state);
    const confirming = clip.id === state.confirmDelete;
    return h(
        "li",
        { class: "bmw-item" },
        h(
            "button",
            {
                class: "bmw-row",
                "aria-pressed": String(clip.id === state.activeId),
                disabled: busy,
                onclick: () => loopCam.activate(clip.id),
            },
            h(
                "span",
                { class: "bmw-row-main" },
                clip.name,
                h(
                    "span",
                    { class: "bmw-sub" },
                    [
                        formatSeconds(clip.seconds),
                        `${clip.width}×${clip.height}`,
                        clip.bytes != null && formatBytes(clip.bytes),
                    ]
                        .filter(Boolean)
                        .join(" · "),
                ),
            ),
            tag &&
                h(
                    "span",
                    { class: "bmw-badge", "data-tone": tag.tone },
                    tag.text,
                ),
        ),
        h(
            "button",
            {
                class: "bmw-icon",
                title: "Rename",
                "aria-label": `Rename ${clip.name}`,
                disabled: busy,
                onclick: () =>
                    loopCam.update({
                        renaming: { id: clip.id, draft: clip.name },
                    }),
            },
            "✎",
        ),
        confirming
            ? h(
                  "button",
                  {
                      class: "bmw-small",
                      "data-tone": "down",
                      "aria-label": `Confirm deleting ${clip.name}`,
                      onclick: () => loopCam.remove(clip.id),
                  },
                  "Delete?",
              )
            : h(
                  "button",
                  {
                      class: "bmw-icon",
                      title: "Delete",
                      "aria-label": `Delete ${clip.name}`,
                      disabled: busy,
                      onclick: () => loopCam.remove(clip.id),
                  },
                  "✕",
              ),
    );
};

const clipList = (h, state, busy) =>
    state.clips.length > 0 &&
    h(
        "section",
        {},
        h(
            "p",
            { class: "bmw-section-title" },
            `Clips (${state.clips.length} · ${formatBytes(totalBytes(state.clips))})`,
        ),
        h(
            "ul",
            { class: "bmw-list" },
            state.clips.map((clip) =>
                state.renaming?.id === clip.id
                    ? renameRow(h, clip, state)
                    : clipRow(h, clip, state, busy),
            ),
        ),
    );

const crossfadeToggle = (h, state) => {
    const box = h("input", {
        type: "checkbox",
        checked: state.crossfade,
        onchange: (event) => loopCam.setCrossfade(event.target.checked),
    });
    box.style.accentColor = "var(--accent)";
    box.style.margin = "0";
    const label = h(
        "label",
        {
            class: "bmw-hint",
            title: "Dissolve over half a second when switching between your camera, clips and the card",
        },
        box,
        "Crossfade when switching",
    );
    Object.assign(label.style, {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        cursor: "pointer",
    });
    return label;
};

// What "Loop camera" shows right now, in a few words.
const showingLabel = (state) => {
    if (state.activeId === LIVE_ID) return "Your real camera";
    if (state.activeId === CARD_ID)
        return `Card: “${state.card.title.trim() || "(blank)"}”`;
    const clip = state.clips.find((entry) => entry.id === state.activeId);
    return clip ? `Clip: ${clip.name}` : "Nothing yet";
};

// Two separate facts: whether Meet is using "Loop camera", and what it shows. Plus the way
// back to the real camera.
// People can hear you while a clip or the card says you're away: the easiest way to get caught out.
const micWarning = (h, state) => {
    const showingStandIn = state.activeId && state.activeId !== LIVE_ID;
    if (!showingStandIn || !loopCam.player.inUse() || micIsOn() !== true)
        return null;
    const row = h(
        "div",
        { class: "bmw-form", role: "alert" },
        h("span", { class: "bmw-badge", "data-tone": "down" }, "Mic on"),
        h(
            "p",
            { class: "bmw-hint bmw-spacer bmw-down" },
            "People can still hear you.",
        ),
        h(
            "button",
            {
                class: "bmw-small",
                "data-tone": "down",
                onclick: () => muteMic(),
            },
            "Mute mic",
        ),
    );
    row.style.alignItems = "center";
    return row;
};

const statusBar = (h, state, busy) => {
    const inMeet = loopCam.player.inUse();
    const opening = state.switchingTo === LIVE_ID;
    const useCamera =
        state.activeId !== LIVE_ID &&
        h(
            "button",
            {
                class: "bmw-small",
                "data-tone": "accent",
                title: "Show your real camera through Loop camera",
                disabled: busy || Boolean(state.switchingTo),
                onclick: () => loopCam.goLive(),
            },
            opening ? "Opening camera…" : "Use real camera",
        );
    const line = h(
        "div",
        { class: "bmw-form" },
        h(
            "span",
            { class: "bmw-badge", "data-tone": inMeet ? "up" : null },
            inMeet ? "In Meet" : "Not in Meet",
        ),
        h("p", { class: "bmw-hint bmw-spacer" }, showingLabel(state)),
        useCamera,
    );
    line.style.alignItems = "center";
    return [
        line,
        micWarning(h, state),
        !inMeet &&
            h(
                "p",
                { class: "bmw-hint" },
                "To send it, pick “Loop camera” from ⌄ next to Meet's camera button.",
            ),
        crossfadeToggle(h, state),
    ];
};

const tabs = (h, state) =>
    h(
        "div",
        {
            class: "bmw-segmented",
            role: "tablist",
            "aria-label": "What to send",
        },
        [
            ["clips", "Clips"],
            ["card", "Text card"],
        ].map(([id, label]) =>
            h(
                "button",
                {
                    role: "tab",
                    "aria-selected": String(state.tab === id),
                    "aria-pressed": String(state.tab === id),
                    onclick: () => loopCam.update({ tab: id }),
                },
                label,
            ),
        ),
    );

// The card as Meet will see it, drawn from the card's own canvas so typing updates it at once.
let cardThumb = null;
const drawCardThumb = () => {
    if (!cardThumb) return;
    cardThumb
        .getContext("2d")
        .drawImage(
            loopCam.cardSource.canvas,
            0,
            0,
            cardThumb.width,
            cardThumb.height,
        );
};

const cardStatus = (h, state, busy) => {
    if (state.activeId !== CARD_ID) {
        return h(
            "div",
            { class: "bmw-form" },
            h("p", { class: "bmw-hint bmw-spacer" }, "Not showing yet."),
            h(
                "button",
                {
                    class: "bmw-button",
                    disabled: busy,
                    onclick: () => loopCam.showCard(),
                },
                "Show this card",
            ),
        );
    }
    return h(
        "div",
        { class: "bmw-form" },
        h("span", { class: "bmw-badge", "data-tone": "accent" }, "showing"),
        h(
            "p",
            { class: "bmw-hint bmw-spacer" },
            "Edits show up straight away.",
        ),
    );
};

const textChip = (h, state, title) =>
    h(
        "button",
        {
            class: "bmw-small",
            "data-tone": state.card.title === title && "accent",
            "aria-pressed": String(state.card.title === title),
            onclick: () => loopCam.editCard({ title }),
        },
        title,
    );

// A saved text: the chip plus a ✕ that forgets it.
const savedChip = (h, state, title) => {
    const forget = h(
        "button",
        {
            class: "bmw-small",
            title: "Remove from saved texts",
            "aria-label": `Remove “${title}” from saved texts`,
            onclick: () => loopCam.forgetText(title),
        },
        "✕",
    );
    const pair = h(
        "span",
        { class: "bmw-item" },
        textChip(h, state, title),
        forget,
    );
    pair.style.gap = "2px";
    return pair;
};

const presetChips = (h, state) => {
    const row = h(
        "div",
        {
            class: "bmw-form",
            role: "group",
            "aria-label": "Default and saved texts",
        },
        PRESETS.map((preset) => textChip(h, state, preset)),
        state.savedTexts.map((title) => savedChip(h, state, title)),
    );
    row.style.flexWrap = "wrap";
    return row;
};

const titleRow = (h, state) => {
    const input = textInput(
        h,
        "title",
        "Card text",
        "Or type your own",
        state.card.title,
    );
    const save = h(
        "button",
        {
            class: "bmw-small",
            title: "Keep this text as a chip above",
            onclick: () => loopCam.saveText(),
        },
        "☆ Save",
    );
    return h("div", { class: "bmw-form" }, input, save);
};

const textInput = (h, field, label, placeholder, value) =>
    h("input", {
        class: "bmw-input",
        "aria-label": label,
        placeholder,
        value,
        maxlength: field === "title" ? 80 : 60,
        oninput: (event) => {
            loopCam.editCard(
                { [field]: event.target.value },
                { redraw: false },
            );
            drawCardThumb();
        },
    });

const MAX_CUSTOM_MINUTES = 480;

const timerPicker = (h, state) =>
    h(
        "div",
        { class: "bmw-segmented", role: "group", "aria-label": "Countdown" },
        [0, ...TIMER_MINUTES].map((minutes) => {
            const selected = (state.card.timer?.minutes ?? 0) === minutes;
            return h(
                "button",
                {
                    "aria-pressed": String(selected),
                    title: minutes && selected ? "Restart the countdown" : null,
                    onclick: () => loopCam.setTimer(minutes),
                },
                minutes ? `${minutes} min` : "Off",
            );
        }),
    );

// The typed minutes as a number, or null unless it's a whole number from 1 to MAX_CUSTOM_MINUTES.
const parseMinutes = (draft) => {
    const minutes = Number(draft);
    return Number.isInteger(minutes) &&
        minutes >= 1 &&
        minutes <= MAX_CUSTOM_MINUTES
        ? minutes
        : null;
};

// Any whole number of minutes. Enter or Start runs it.
const customTimer = (h, state) => {
    const start = (event) => {
        event.preventDefault();
        const minutes = parseMinutes(state.customMinutes);
        if (minutes) loopCam.setTimer(minutes);
    };
    const input = h("input", {
        class: "bmw-input",
        type: "number",
        min: 1,
        max: MAX_CUSTOM_MINUTES,
        step: 1,
        inputmode: "numeric",
        placeholder: "Custom minutes, e.g. 45",
        "aria-label": "Custom countdown in minutes",
        value: state.customMinutes,
        oninput: (event) => {
            state.customMinutes = event.target.value;
            button.disabled = !parseMinutes(event.target.value);
        },
    });
    const button = h(
        "button",
        {
            class: "bmw-button",
            type: "submit",
            disabled: !parseMinutes(state.customMinutes),
        },
        "Start",
    );
    return h("form", { class: "bmw-form", onsubmit: start }, input, button);
};

const themeSwatch = (h, theme, selected) => {
    const swatch = h("button", {
        class: "bmw-icon",
        title: theme.name,
        "aria-label": `${theme.name} theme`,
        "aria-pressed": String(selected),
        onclick: () => loopCam.editCard({ theme: theme.id }),
    });
    Object.assign(swatch.style, {
        width: "28px",
        height: "28px",
        borderRadius: "50%",
        background: `linear-gradient(135deg, ${theme.background[0]}, ${theme.background[1]} 60%, ${theme.accent})`,
        boxShadow: selected
            ? `0 0 0 2px var(--surface), 0 0 0 4px ${theme.accent}`
            : "inset 0 0 0 1px rgba(127, 127, 127, 0.35)",
    });
    return swatch;
};

const cardPanel = (h, state, busy) => {
    cardThumb = h("canvas", {
        width: 320,
        height: 180,
        "aria-label": "Card preview",
    });
    Object.assign(cardThumb.style, {
        display: "block",
        width: "100%",
        aspectRatio: "16 / 9",
        borderRadius: "8px",
    });
    drawCardThumb();
    return [
        h(
            "section",
            { class: "bmw-list" },
            cardThumb,
            cardStatus(h, state, busy),
            h("p", { class: "bmw-hint" }, MIRROR_NOTE),
        ),
        h(
            "section",
            { class: "bmw-list" },
            h("p", { class: "bmw-section-title" }, "Text"),
            presetChips(h, state),
            titleRow(h, state),
            textInput(
                h,
                "subtitle",
                "Subtitle",
                "Subtitle (optional), e.g. your name or “Back at 4:30”",
                state.card.subtitle,
            ),
        ),
        h(
            "section",
            { class: "bmw-list" },
            h("p", { class: "bmw-section-title" }, "Countdown"),
            timerPicker(h, state),
            customTimer(h, state),
            h(
                "p",
                { class: "bmw-hint" },
                "Shows “Back in 4:32” under the text, ticking down. Click the same time again to restart it.",
            ),
        ),
        h(
            "section",
            { class: "bmw-list" },
            h(
                "p",
                { class: "bmw-section-title" },
                `Theme · ${themeById(state.card.theme).name}`,
            ),
            h(
                "div",
                { class: "bmw-form", role: "group", "aria-label": "Theme" },
                THEMES.map((theme) =>
                    themeSwatch(h, theme, theme.id === state.card.theme),
                ),
            ),
        ),
    ];
};

const render = (state, { h }) => {
    const busy = BUSY_PHASES.includes(state.phase);
    const cardTab = TEXT_CARD_ENABLED && state.tab === "card";
    const content = cardTab
        ? cardPanel(h, state, busy)
        : [recordCard(h, state, busy), clipList(h, state, busy)];
    if (!cardTab) cardThumb = null;
    return [
        ...statusBar(h, state, busy),
        TEXT_CARD_ENABLED && tabs(h, state),
        ...content,
    ];
};

// The preview shows the camera while recording and the active clip the rest of the time, and
// stays out of the way while there's nothing to show.
const createPreview = (h) => {
    const video = h("video", {
        autoplay: true,
        muted: true,
        playsinline: true,
        "aria-label": "Preview",
    });
    Object.assign(video.style, {
        display: "block",
        width: "100%",
        aspectRatio: "16 / 9",
        objectFit: "cover",
        borderRadius: "8px",
        background: "#000",
    });
    const loopTrack = loopCam.player.createTrack({ preview: true });
    const loopStream = new MediaStream([loopTrack]);

    const sync = () => {
        const { camera } = loopCam.state;
        const wanted = camera ?? loopStream;
        if (video.srcObject !== wanted) video.srcObject = wanted;
        // Mirrored while recording or live, like a selfie view; clips play as Meet will send them.
        video.style.transform =
            camera || loopCam.state.activeId === LIVE_ID ? "scaleX(-1)" : "";
        // The card tab has its own preview, so this one steps aside there.
        const nothingToShow =
            !loopCam.player.settings ||
            (TEXT_CARD_ENABLED && loopCam.state.tab === "card");
        const hidden = !camera && nothingToShow;
        video.parentElement?.toggleAttribute("hidden", hidden);
        // Autoplay doesn't start while hidden (the widget can open on the card tab), so start
        // it once there's something to see.
        if (!hidden && video.paused) {
            video
                .play()
                .catch((error) =>
                    console.warn(
                        "[loop-cam] the preview would not play",
                        error,
                    ),
                );
        }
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
