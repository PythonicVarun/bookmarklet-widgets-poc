// Plays a recorded clip as a live video track, frame by frame, choosing frames with the
// sequencer and crossfading over each jump.
//
// The clock runs in a worker. Chrome slows main-thread timers in background tabs to about once
// a second, which would freeze the loop as soon as you switch away from Meet; worker timers
// aren't throttled that way, and their messages still arrive on time.

import { buildJumpTable, createSequencer } from "./engine.js";

const CROSSFADE_SECONDS = 0.4;
const MIN_RUN_SECONDS = 1.5;
const MIN_GAP_SECONDS = 1;
const MEAN_SECONDS_BETWEEN_JUMPS = 2.5;
const END_ZONE_SECONDS = 2;
const TICKER_SOURCE = "let id = 0; onmessage = ({ data }) => { clearInterval(id); if (data) id = setInterval(() => postMessage(0), data); };";

// Meet enforces Trusted Types, so a worker URL has to come from a policy.
let tickerPolicy = null;
const startTicker = (intervalMs, onTick) => {
    tickerPolicy ??= window.trustedTypes?.createPolicy("loop-cam-ticker", { createScriptURL: (url) => url }) ?? {
        createScriptURL: (url) => url,
    };
    const url = URL.createObjectURL(new Blob([TICKER_SOURCE], { type: "text/javascript" }));
    const worker = new Worker(tickerPolicy.createScriptURL(url));
    URL.revokeObjectURL(url);
    worker.onmessage = onTick;
    worker.postMessage(intervalMs);
    return () => worker.terminate();
};

export const prepareClip = (clip) => {
    const seconds = (value) => Math.round(value * clip.fps);
    const minRun = seconds(MIN_RUN_SECONDS);
    return {
        ...clip,
        minRun,
        jumps: buildJumpTable(clip.thumbs, { minGap: seconds(MIN_GAP_SECONDS), minRun }),
    };
};

// One running loop shared by every track handed out; it stops when the last one stops.
export const createPlayer = (clip) => {
    const { fps, frames, width, height } = clip;
    const fadeFrames = Math.max(1, Math.round(CROSSFADE_SECONDS * fps));
    const step = createSequencer({
        frameCount: frames.length,
        jumps: clip.jumps,
        minRun: clip.minRun,
        jumpChance: 1 / (MEAN_SECONDS_BETWEEN_JUMPS * fps),
        endZone: Math.round(END_ZONE_SECONDS * fps),
        start: Math.floor(Math.random() * frames.length),
    });
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    const generator = new MediaStreamTrackGenerator({ kind: "video" });
    const writer = generator.writable.getWriter();

    let shown = 0; // last frame drawn
    let ghost = null; // where the old path would have gone, faded out over a jump
    let busy = false;
    let stopTicker = null;
    let users = 0;
    let pageUsers = 0; // tracks the page asked for, not the widget's own preview

    const draw = async (index) => {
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

    const tick = async () => {
        if (busy) return; // a slow decode drops a frame instead of queueing them up
        busy = true;
        try {
            const { index, jumped } = step();
            if (jumped) ghost = { index: shown + 1, left: fadeFrames };
            shown = index;
            await draw(index);
            await writer.write(new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) }));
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
        };
        users += 1;
        pageUsers += weight;
        stopTicker ??= startTicker(1000 / fps, tick);
        return track;
    };

    return { createTrack, stop, inUse: () => pageUsers > 0, settings: { width, height, frameRate: fps } };
};
