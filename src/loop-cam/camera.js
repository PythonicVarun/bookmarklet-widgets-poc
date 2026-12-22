// The real camera as a player source. Sending it through "Loop camera" too means Meet keeps
// one device the whole call, and the widget switches between live, clips and the card without
// Meet's own device switch (and its black flash).

const FIRST_FRAME_TIMEOUT_MS = 5000;
const DEFAULT_FPS = 30;

const timeout = (ms, message) => new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms));

// Keeps only the newest frame from the camera; older ones are closed as soon as a newer arrives.
const latestFrames = (track) => {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    let latest = null;
    let markReady;
    const ready = new Promise((resolve) => (markReady = resolve));
    const pump = async () => {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            latest?.close();
            latest = value;
            markReady();
        }
    };
    pump().catch((error) => console.error("[loop-cam] the live camera stopped sending frames", error));
    return {
        ready,
        take: () => {
            const frame = latest;
            latest = null;
            return frame;
        },
        clear: () => {
            latest?.close();
            latest = null;
        },
    };
};

/**
 * Opens the camera and resolves once its first frame is in, so switching to live never shows a
 * blank. stop() turns the camera (and its light) off.
 */
export const openCameraSource = async (getRealCamera, videoConstraints) => {
    const stream = await getRealCamera({ video: videoConstraints });
    const [track] = stream.getVideoTracks();
    const frames = latestFrames(track);
    const stop = () => {
        track.stop();
        frames.clear();
    };
    try {
        await Promise.race([frames.ready, timeout(FIRST_FRAME_TIMEOUT_MS, "the camera sent no picture")]);
    } catch (error) {
        stop();
        throw error;
    }

    const { width, height, frameRate } = track.getSettings();
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    // Between camera frames the canvas keeps the last one, so a slow camera repeats, never blanks.
    const nextFrame = async () => {
        const frame = frames.take();
        if (!frame) return;
        context.drawImage(frame, 0, 0, width, height);
        frame.close();
    };
    return { canvas, width, height, fps: Math.round(frameRate) || DEFAULT_FPS, nextFrame, stop };
};
