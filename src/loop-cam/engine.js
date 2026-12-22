// Decides which recorded frame to show next so the clip never visibly repeats.
//
// Based on "Video Textures" (Schödl et al., SIGGRAPH 2000): play the clip forward, and now and
// then jump to another frame that looks like the one that would have come next. Jumps land at
// random among the good matches, so there's no fixed cycle to spot, and the player crossfades
// over each jump to hide what's left of the seam.

// Weights over neighbouring frame pairs, so a jump also matches the motion around it, not just
// one still (the paper's "preserving dynamics").
const DYNAMICS_WEIGHTS = [1, 2, 1];

// Mean absolute difference of two grayscale thumbnails, 0 (same) to 255.
export const thumbDistance = (a, b) => {
    let sum = 0;
    for (let k = 0; k < a.length; k++) sum += Math.abs(a[k] - b[k]);
    return sum / a.length;
};

export const distanceMatrix = (thumbs) => {
    const n = thumbs.length;
    const matrix = new Float32Array(n * n);
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const d = thumbDistance(thumbs[i], thumbs[j]);
            matrix[i * n + j] = d;
            matrix[j * n + i] = d;
        }
    }
    return matrix;
};

// Distance between frame i and frame j, averaged with their neighbours (i-1, j-1) and (i+1, j+1).
const dynamicDistance = (matrix, n, i, j) => {
    const half = (DYNAMICS_WEIGHTS.length - 1) / 2;
    let sum = 0;
    let weights = 0;
    DYNAMICS_WEIGHTS.forEach((weight, index) => {
        const a = i + index - half;
        const b = j + index - half;
        if (a < 0 || b < 0 || a >= n || b >= n) return;
        sum += weight * matrix[a * n + b];
        weights += weight;
    });
    return sum / weights;
};

const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? Infinity;
};

/**
 * For every frame i, the best few frames j to show right after i instead of i + 1.
 * Showing j after i looks natural when j - 1 looks like i.
 * minGap: skip jumps that barely move (they read as a stutter).
 * minRun: frames to play after landing, so a jump never lands right before the end.
 */
export const buildJumpTable = (thumbs, { minGap, minRun, perFrame = 6 }) => {
    const n = thumbs.length;
    const matrix = distanceMatrix(thumbs);
    const table = [];
    for (let i = 0; i < n; i++) {
        const options = [];
        for (let j = 1; j <= n - 1 - minRun; j++) {
            if (Math.abs(j - (i + 1)) < minGap) continue;
            options.push({ to: j, cost: dynamicDistance(matrix, n, i, j - 1) });
        }
        options.sort((a, b) => a.cost - b.cost);
        table.push(options.slice(0, perFrame));
    }
    // A jump counts as good when it beats the typical frame's best option.
    const threshold = median(table.filter((options) => options.length).map((options) => options[0].cost));
    return { table, threshold };
};

// Picks among the options, cheaper ones far more likely.
const pickWeighted = (options, scale, random) => {
    const weights = options.map((option) => Math.exp(-option.cost / Math.max(scale, 1e-6)));
    let roll = random() * weights.reduce((total, weight) => total + weight, 0);
    for (let k = 0; k < options.length; k++) {
        roll -= weights[k];
        if (roll <= 0) return options[k];
    }
    return options[options.length - 1];
};

/**
 * Returns step(), which gives { index, jumped } for the next frame to show.
 * jumpChance: chance per frame of taking a good jump once minRun frames have played.
 * endZone: frames before the end where any good jump is taken; the last frame always jumps.
 */
export const createSequencer = ({ frameCount, jumps, minRun, jumpChance, endZone, random = Math.random, start = 0 }) => {
    const { table, threshold } = jumps;
    let index = Math.min(start, frameCount - 1);
    let sinceJump = 0;

    const goodOptions = (frame) => table[frame].filter((option) => option.cost <= threshold);

    const chooseJump = () => {
        if (index >= frameCount - 1) {
            // Only empty for a clip too short to jump anywhere: restart it.
            return table[index].length ? pickWeighted(table[index], threshold / 2, random) : { to: 0 };
        }
        if (sinceJump < minRun) return null;
        const options = goodOptions(index);
        if (!options.length) return null;
        const nearEnd = index >= frameCount - 1 - endZone;
        if (!nearEnd && random() >= jumpChance) return null;
        return pickWeighted(options, threshold / 2, random);
    };

    return () => {
        const jump = chooseJump();
        if (jump) {
            index = jump.to;
            sinceJump = 0;
            return { index, jumped: true };
        }
        index += 1;
        sinceJump += 1;
        return { index, jumped: false };
    };
};
