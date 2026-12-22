// Records a clip from the real camera as JPEG frames, plus a tiny grayscale thumbnail of each
// one for the sequencer to compare. JPEG keeps 15 s of 720p around 40 MB instead of over 1 GB of
// raw frames, and decoding one per frame during playback is cheap.

const THUMB_WIDTH = 32;
const JPEG_QUALITY = 0.85;

const grayThumb = (frame, context, width, height) => {
    context.drawImage(frame, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const gray = new Float32Array(width * height);
    for (let p = 0; p < gray.length; p++) {
        gray[p] = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
    }
    return gray;
};

const encodeFrame = async (frame, canvas) => {
    canvas.getContext("2d").drawImage(frame, 0, 0, canvas.width, canvas.height);
    return canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY });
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
    const frames = [];
    const thumbs = [];
    const timestamps = [];
    let canvas = null;
    let thumbContext = null;
    let thumbHeight = 0;
    try {
        while (true) {
            const { value: frame, done } = await reader.read();
            if (done) break;
            try {
                if (!canvas) {
                    canvas = new OffscreenCanvas(frame.displayWidth, frame.displayHeight);
                    thumbHeight = Math.round((THUMB_WIDTH * frame.displayHeight) / frame.displayWidth);
                    thumbContext = new OffscreenCanvas(THUMB_WIDTH, thumbHeight).getContext("2d", { willReadFrequently: true });
                }
                thumbs.push(grayThumb(frame, thumbContext, THUMB_WIDTH, thumbHeight));
                frames.push(await encodeFrame(frame, canvas));
                timestamps.push(frame.timestamp);
            } finally {
                frame.close();
            }
            const elapsedMs = (timestamps[timestamps.length - 1] - timestamps[0]) / 1000;
            onProgress?.(Math.min(elapsedMs / durationMs, 1));
            if (elapsedMs >= durationMs) break;
        }
    } finally {
        await reader.cancel();
    }
    if (frames.length < 2) throw new Error("The camera sent no frames. Is it in use by another app?");
    return { width: canvas.width, height: canvas.height, fps: measuredFps(timestamps), frames, thumbs };
};
