// Plays a recorded clip as a live video track, frame by frame, choosing frames with the
// sequencer and crossfading over each jump.
//
// The clock runs in a worker. Chrome slows main-thread timers in background tabs to about once
// a second, which would freeze the loop as soon as you switch away from Meet; worker timers
// aren't throttled that way, and their messages still arrive on time.

import { buildJumpTable, createSequencer } from "./engine.js";
import { createSwitchFade } from "./fade.js";
import { startWorker } from "./worker.js";

const CROSSFADE_SECONDS = 0.4;
const MIN_RUN_SECONDS = 1.5;
const MIN_GAP_SECONDS = 1;
const MEAN_SECONDS_BETWEEN_JUMPS = 2.5;
const END_ZONE_SECONDS = 2;
const TICKER_SOURCE = "let id = 0; onmessage = ({ data }) => { clearInterval(id); if (data) id = setInterval(() => postMessage(0), data); };";

const startTicker = (intervalMs, onTick) => {
    const worker = startWorker(TICKER_SOURCE);
    worker.onmessage = onTick;
    worker.postMessage(intervalMs);
    return () => worker.terminate();
};

// Ready to play: the jump table, computed once per clip and saved with it (a 60 s clip takes
// about a second). Thumbnails are only needed to build the table, so they're dropped after.
export const prepareClip = (clip) => {
    if (clip.jumps) return clip;
    const { thumbs, ...rest } = clip;
    const seconds = (value) => Math.round(value * clip.fps);
    const minRun = seconds(MIN_RUN_SECONDS);
    return { ...rest, minRun, jumps: buildJumpTable(thumbs, { minGap: seconds(MIN_GAP_SECONDS), minRun }) };
};

// A source is anything the player can send: { canvas, width, height, fps, nextFrame() }.
// nextFrame() draws the next frame onto canvas. This one plays a recorded clip.
export const createClipSource = (clip) => {
    const canvas = new OffscreenCanvas(clip.width, clip.height);
    const context = canvas.getContext("2d");
    const fadeFrames = Math.max(1, Math.round(CROSSFADE_SECONDS * clip.fps));
    const step = createSequencer({
        frameCount: clip.frames.length,
        jumps: clip.jumps,
        minRun: clip.minRun,
        jumpChance: 1 / (MEAN_SECONDS_BETWEEN_JUMPS * clip.fps),
        endZone: Math.round(END_ZONE_SECONDS * clip.fps),
        start: Math.floor(Math.random() * clip.frames.length),
    });
    let shown = 0; // last frame drawn
    let ghost = null; // where the old path would have gone, faded out over a jump

    const drawFrame = async (index) => {
        const { frames, width, height } = clip;
        const current = await createImageBitmap(frames[index]);
        context.globalAlpha = 1;
        context.drawImage(current, 0, 0, width, height);
        current.close();
        if (!ghost) return;
        const old = await createImageBitmap(frames[Math.min(ghost.index, frames.length - 1)]);
        context.globalAlpha = ghost.left / (fadeFrames + 1);
        context.drawImage(old, 0, 0, width, height);
        old.close();
        ghost = ghost.left > 1 ? { index: ghost.index + 1, left: ghost.left - 1 } : null;
    };

    return {
        canvas,
        width: clip.width,
        height: clip.height,
        fps: clip.fps,
        nextFrame: async () => {
            const { index, jumped } = step();
            if (jumped) ghost = { index: shown + 1, left: fadeFrames };
            shown = index;
            await drawFrame(index);
        },
    };
};

/**
 * One loop shared by every track handed out. setSource() swaps what it plays, live, so tracks
 * Meet already holds switch too. The clock stops when the last track stops.
 * onUseChange() is called when the page starts or stops using a track.
 */
export const createPlayer = ({ onUseChange } = {}) => {
    const generator = new MediaStreamTrackGenerator({ kind: "video" });
    const writer = generator.writable.getWriter();
    let source = null;
    let busy = false;
    let stopTicker = null;
    let users = 0;
    let pageUsers = 0; // tracks the page asked for, not the widget's own preview
    const fade = createSwitchFade();
    let crossfade = false;

    const tick = async () => {
        if (busy || !source) return; // a slow decode drops a frame instead of queueing them up
        busy = true;
        const current = source;
        try {
            await current.nextFrame();
            if (current !== source) return; // the source changed while this frame was drawn
            await writer.write(new VideoFrame(fade.frameFor(current), { timestamp: Math.round(performance.now() * 1000) }));
        } catch (error) {
            console.error("[loop-cam] could not draw a frame", error);
        } finally {
            busy = false;
        }
    };

    const stop = () => {
        stopTicker?.();
        stopTicker = null;
    };

    const start = () => {
        stop();
        if (source && users > 0) stopTicker = startTicker(1000 / source.fps, tick);
    };

    // null stops sending; tracks already handed out keep their last frame. With crossfade on, a
    // switch between two sources dissolves instead of cutting.
    const setSource = (next) => {
        if (crossfade && source && next && next !== source) fade.begin(source.canvas);
        else fade.cancel();
        source = next;
        start();
    };

    // A new track for one consumer. Stopping it (Meet does on camera off or switch) releases it.
    const createTrack = ({ preview = false } = {}) => {
        const weight = preview ? 0 : 1;
        const track = generator.clone();
        const stopTrack = track.stop.bind(track);
        let live = true;
        track.stop = () => {
            stopTrack();
            if (!live) return;
            live = false;
            users -= 1;
            pageUsers -= weight;
            if (users === 0) stop();
            if (weight) onUseChange?.();
        };
        users += 1;
        pageUsers += weight;
        if (!stopTicker) start();
        if (weight) onUseChange?.();
        return track;
    };

    return {
        setSource,
        setCrossfade: (on) => {
            crossfade = on;
            if (!on) fade.cancel();
        },
        createTrack,
        inUse: () => pageUsers > 0,
        // null while there's nothing to send, which also keeps "Loop camera" out of the device list.
        get settings() {
            if (!source) return null;
            return { width: source.width, height: source.height, frameRate: source.fps };
        },
    };
};
