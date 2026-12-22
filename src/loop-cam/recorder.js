// Records a clip from the real camera as JPEG frames, plus a tiny grayscale thumbnail of each
// one for the sequencer to compare. JPEG keeps 15 s of 720p around 40 MB instead of over 1 GB of
// raw frames, and decoding one per frame during playback is cheap.
//
// JPEG encoding runs in a worker. On the main thread Chrome only encodes when the page is idle
// and otherwise waits up to a second, so a busy page (Meet mid-call) recorded at about 2.5 fps.
// The worker encodes straight away and capture keeps up at 30 fps.

import { startWorker } from "./worker.js";

const THUMB_WIDTH = 32;
const JPEG_QUALITY = 0.85;
const ENCODER_SOURCE = `onmessage = async ({ data: { id, bitmap, quality } }) => {
    try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close();
        postMessage({ id, blob: await canvas.convertToBlob({ type: "image/jpeg", quality }) });
    } catch (error) {
        postMessage({ id, error: String(error) });
    }
};`;

// Hands bitmaps to the worker and resolves each with its JPEG.
const createEncoder = () => {
    const worker = startWorker(ENCODER_SOURCE);
    const waiting = new Map();
    let nextId = 0;
    worker.onmessage = ({ data }) => {
        const { resolve, reject } = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.error) reject(new Error(`JPEG encoding failed: ${data.error}`));
        else resolve(data.blob);
    };
    return {
        encode: (bitmap) =>
            new Promise((resolve, reject) => {
                const id = nextId++;
                waiting.set(id, { resolve, reject });
                worker.postMessage({ id, bitmap, quality: JPEG_QUALITY }, [bitmap]);
            }),
        stop: () => worker.terminate(),
    };
};

const grayThumb = (frame, context, width, height) => {
    context.drawImage(frame, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const gray = new Float32Array(width * height);
    for (let p = 0; p < gray.length; p++) {
        gray[p] = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
    }
    return gray;
};

// Frames per second from the camera's own timestamps (microseconds), not what it promised.
const measuredFps = (timestamps) => {
    const spanSeconds = (timestamps[timestamps.length - 1] - timestamps[0]) / 1e6;
    return spanSeconds > 0 ? (timestamps.length - 1) / spanSeconds : 30;
};

/**
 * Reads frames off a live video track until durationMs has passed.
 * onProgress(fraction) is called as frames come in.
 */
export const recordClip = async (track, { durationMs, onProgress }) => {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    const encoder = createEncoder();
    const jpegs = [];
    const thumbs = [];
    const timestamps = [];
    let size = null;
    let thumbContext = null;
    let thumbHeight = 0;
    try {
        while (true) {
            const { value: frame, done } = await reader.read();
            if (done) break;
            try {
                if (!size) {
                    size = { width: frame.displayWidth, height: frame.displayHeight };
                    thumbHeight = Math.round((THUMB_WIDTH * size.height) / size.width);
                    thumbContext = new OffscreenCanvas(THUMB_WIDTH, thumbHeight).getContext("2d", { willReadFrequently: true });
                }
                thumbs.push(grayThumb(frame, thumbContext, THUMB_WIDTH, thumbHeight));
                jpegs.push(encoder.encode(await createImageBitmap(frame)));
                timestamps.push(frame.timestamp);
            } finally {
                frame.close();
            }
            const elapsedMs = (timestamps[timestamps.length - 1] - timestamps[0]) / 1000;
            onProgress?.(Math.min(elapsedMs / durationMs, 1));
            if (elapsedMs >= durationMs) break;
        }
        const frames = await Promise.all(jpegs);
        if (frames.length < 2) throw new Error("The camera sent no frames. Is it in use by another app?");
        return { ...size, fps: measuredFps(timestamps), frames, thumbs };
    } finally {
        encoder.stop();
        await reader.cancel();
    }
};
