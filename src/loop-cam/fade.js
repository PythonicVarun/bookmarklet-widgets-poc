// Blends the outgoing source's last picture into the new one when the player switches (live,
// a clip, the card), so others in the call see a short dissolve instead of a hard cut.

const FADE_MS = 500;

// Eases in and out, so the dissolve doesn't start or stop abruptly.
const smoothstep = (t) => t * t * (3 - 2 * t);

// Draws image over the whole canvas, cropped to keep its shape, like object-fit: cover.
const drawCover = (context, image, width, height) => {
    const scale = Math.max(width / image.width, height / image.height);
    const drawWidth = image.width * scale;
    const drawHeight = image.height * scale;
    context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
};

export const createSwitchFade = ({ durationMs = FADE_MS } = {}) => {
    let from = null; // a copy of the outgoing picture while a fade runs
    let startedAt = 0;
    let output = null;

    // Copies the picture now, since the old source may stop or redraw its canvas right after.
    const begin = (canvas) => {
        from = new OffscreenCanvas(canvas.width, canvas.height);
        from.getContext("2d").drawImage(canvas, 0, 0);
        startedAt = performance.now();
    };

    const cancel = () => {
        from = null;
    };

    // Reuses one output canvas, remade only when the new source's size differs.
    const outputFor = (width, height) => {
        if (output?.canvas.width !== width || output.canvas.height !== height) {
            const canvas = new OffscreenCanvas(width, height);
            output = { canvas, context: canvas.getContext("2d") };
        }
        return output;
    };

    /** The canvas to send this tick: the source's own, or a blend while a fade runs. */
    const frameFor = (source) => {
        if (!from) return source.canvas;
        const progress = (performance.now() - startedAt) / durationMs;
        if (progress >= 1) {
            from = null;
            return source.canvas;
        }
        const { width, height } = source.canvas;
        const { canvas, context } = outputFor(width, height);
        context.globalAlpha = 1;
        context.drawImage(source.canvas, 0, 0, width, height);
        context.globalAlpha = 1 - smoothstep(progress);
        drawCover(context, from, width, height);
        context.globalAlpha = 1;
        return canvas;
    };

    return { begin, cancel, frameFor };
};
