// A text card to send instead of the camera: a title, an optional countdown and subtitle, on a
// themed background with soft gradient lighting. Drawn at 1280x720 when the card changes, and
// once a second while a countdown runs; the player resends the same frame in between.

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 15;
const FONT_FAMILY = '"Google Sans", Inter, "Segoe UI", system-ui, sans-serif';
const TITLE_MAX_LINES = 3;
const TEXT_WIDTH = 0.8; // of the frame

export const PRESETS = [
    "Be right back",
    "Stepped away for a moment",
    "On mute, listening",
    "Camera off, still here",
    "In another call",
    "In another meeting",
    "Back in 5 minutes",
];

// glows: soft radial light, x/y/r as fractions of the frame.
export const THEMES = [
    {
        id: "midnight",
        name: "Midnight",
        background: ["#0b1020", "#1b2440"],
        glows: [
            { x: 0.15, y: 0.2, r: 0.6, color: "rgba(59, 91, 219, 0.35)" },
            { x: 0.9, y: 0.85, r: 0.55, color: "rgba(124, 92, 252, 0.25)" },
        ],
        text: "#f5f7ff",
        subtext: "#a9b4d6",
        accent: "#7c9cff",
    },
    {
        id: "slate",
        name: "Slate",
        background: ["#1c2025", "#2d333b"],
        glows: [{ x: 0.5, y: 0.1, r: 0.7, color: "rgba(160, 170, 185, 0.18)" }],
        text: "#f0f3f6",
        subtext: "#9ea7b3",
        accent: "#d0d7de",
    },
    {
        id: "aurora",
        name: "Aurora",
        background: ["#120c2e", "#2a0f4a"],
        glows: [
            { x: 0.1, y: 0.15, r: 0.55, color: "rgba(124, 92, 252, 0.45)" },
            { x: 0.85, y: 0.25, r: 0.5, color: "rgba(58, 176, 255, 0.3)" },
            { x: 0.6, y: 0.95, r: 0.6, color: "rgba(224, 92, 181, 0.3)" },
        ],
        text: "#ffffff",
        subtext: "#d9ccff",
        accent: "#e05cb5",
    },
    {
        id: "sunrise",
        name: "Sunrise",
        background: ["#2b1408", "#5a2412"],
        glows: [
            { x: 0.8, y: 0.15, r: 0.6, color: "rgba(255, 138, 61, 0.4)" },
            { x: 0.15, y: 0.9, r: 0.5, color: "rgba(255, 207, 92, 0.22)" },
        ],
        text: "#fff6ec",
        subtext: "#ffd5b8",
        accent: "#ffb15c",
    },
    {
        id: "forest",
        name: "Forest",
        background: ["#06201a", "#0f3a2e"],
        glows: [
            { x: 0.2, y: 0.8, r: 0.6, color: "rgba(47, 191, 143, 0.32)" },
            { x: 0.85, y: 0.2, r: 0.45, color: "rgba(155, 225, 93, 0.18)" },
        ],
        text: "#effff8",
        subtext: "#a8d8c4",
        accent: "#5ee0a8",
    },
    {
        id: "paper",
        name: "Paper",
        background: ["#f8f6f1", "#e8e3d8"],
        glows: [
            { x: 0.85, y: 0.15, r: 0.5, color: "rgba(201, 214, 232, 0.6)" },
            { x: 0.1, y: 0.9, r: 0.5, color: "rgba(217, 205, 186, 0.5)" },
        ],
        text: "#1d1d24",
        subtext: "#5b5b68",
        accent: "#6a4ce0",
    },
];

export const TIMER_MINUTES = [5, 10, 15, 30];

// timer: null, or { minutes, until } with until in epoch ms.
export const DEFAULT_CARD = { title: PRESETS[0], subtitle: "", theme: THEMES[0].id, timer: null };

const pad = (value) => String(value).padStart(2, "0");

/** "Back in 4:32", "Back any moment" once it runs out, or "" with no timer. */
export const countdownLabel = (timer, now = Date.now()) => {
    if (!timer) return "";
    const left = Math.ceil((timer.until - now) / 1000);
    if (left <= 0) return "Back any moment";
    const hours = Math.floor(left / 3600);
    const minutes = Math.floor((left % 3600) / 60);
    const clock = hours ? `${hours}:${pad(minutes)}:${pad(left % 60)}` : `${minutes}:${pad(left % 60)}`;
    return `Back in ${clock}`;
};

export const themeById = (id) => THEMES.find((theme) => theme.id === id) ?? THEMES[0];

const paintBackground = (context, theme) => {
    const gradient = context.createLinearGradient(0, 0, WIDTH, HEIGHT);
    gradient.addColorStop(0, theme.background[0]);
    gradient.addColorStop(1, theme.background[1]);
    context.fillStyle = gradient;
    context.fillRect(0, 0, WIDTH, HEIGHT);
    for (const glow of theme.glows) {
        const x = glow.x * WIDTH;
        const y = glow.y * HEIGHT;
        const radius = glow.r * WIDTH;
        const light = context.createRadialGradient(x, y, 0, x, y, radius);
        light.addColorStop(0, glow.color);
        light.addColorStop(1, "rgba(0, 0, 0, 0)");
        context.fillStyle = light;
        context.fillRect(0, 0, WIDTH, HEIGHT);
    }
};

// Greedy word wrap at the current font.
const wrapLines = (context, text, maxWidth) => {
    const lines = [];
    let line = "";
    for (const word of text.split(/\s+/).filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (line && context.measureText(candidate).width > maxWidth) {
            lines.push(line);
            line = word;
        } else {
            line = candidate;
        }
    }
    if (line) lines.push(line);
    return lines;
};

// The largest title size, from 11% of the height down, that fits in TITLE_MAX_LINES.
const fitTitle = (context, text, maxWidth) => {
    for (let size = HEIGHT * 0.11; ; size *= 0.92) {
        context.font = `600 ${Math.round(size)}px ${FONT_FAMILY}`;
        const lines = wrapLines(context, text, maxWidth);
        const widest = Math.max(...lines.map((line) => context.measureText(line).width));
        if ((lines.length <= TITLE_MAX_LINES && widest <= maxWidth) || size < 20) return { size, lines };
    }
};

const paintText = (context, card, theme, countdown) => {
    const maxWidth = WIDTH * TEXT_WIDTH;
    const title = fitTitle(context, card.title.trim() || " ", maxWidth);
    const titleLineHeight = title.size * 1.15;
    const countdownSize = Math.round(HEIGHT * 0.06);
    const subtitleSize = Math.round(HEIGHT * 0.042);
    const subtitle = card.subtitle.trim();
    const accentGap = title.size * 0.55;
    const blockHeight =
        accentGap + title.lines.length * titleLineHeight + (countdown ? countdownSize * 1.6 : 0) + (subtitle ? subtitleSize * 2 : 0);
    let y = (HEIGHT - blockHeight) / 2;

    context.fillStyle = theme.accent;
    context.beginPath();
    context.roundRect(WIDTH / 2 - 36, y, 72, 5, 3);
    context.fill();
    y += accentGap;

    context.textAlign = "center";
    context.textBaseline = "top";
    context.fillStyle = theme.text;
    context.font = `600 ${Math.round(title.size)}px ${FONT_FAMILY}`;
    for (const line of title.lines) {
        context.fillText(line, WIDTH / 2, y, maxWidth);
        y += titleLineHeight;
    }
    if (countdown) {
        context.fillStyle = theme.accent;
        context.font = `500 ${countdownSize}px ${FONT_FAMILY}`;
        context.fillText(countdown, WIDTH / 2, y + countdownSize * 0.35, maxWidth);
        y += countdownSize * 1.6;
    }
    if (!subtitle) return;
    context.fillStyle = theme.subtext;
    context.font = `400 ${subtitleSize}px ${FONT_FAMILY}`;
    context.fillText(subtitle, WIDTH / 2, y + subtitleSize * 0.6, maxWidth);
};

/**
 * A player source showing a card. update(card) redraws it, live. onTick runs after each
 * countdown redraw, so a preview drawn from the canvas can follow along.
 */
export const createCardSource = (card, { onTick } = {}) => {
    const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
    const context = canvas.getContext("2d");
    let current = card;
    let shownCountdown = "";
    const update = (next) => {
        current = next;
        shownCountdown = countdownLabel(next.timer);
        const theme = themeById(next.theme);
        paintBackground(context, theme);
        paintText(context, next, theme, shownCountdown);
    };
    // Called every frame; only repaints when the countdown text has moved on.
    const nextFrame = async () => {
        if (countdownLabel(current.timer) === shownCountdown) return;
        update(current);
        onTick?.();
    };
    update(card);
    return { canvas, width: WIDTH, height: HEIGHT, fps: FPS, nextFrame, update };
};
