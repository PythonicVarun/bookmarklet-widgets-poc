// Shared shell for every widget: opens a Document Picture-in-Picture window (or an in-page
// panel where PiP isn't available), draws the header, and runs the polling loop.
//
// All DOM is built with createElement/textContent. Gmail enforces Trusted Types, so innerHTML
// throws there, and styles go in through constructed stylesheets so a strict style-src CSP
// can't block them either.

const REGISTRY_KEY = "__bookmarkletWidgets";
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const WINDOW_SIZE = { width: 340, height: 440 };

const MIN_PANEL = { width: 240, height: 120 };
const SAVE_SIZE_DELAY_MS = 300;

const STYLES = `
html, body { height: 100%; margin: 0; }
.bmw {
    --bg: #0a0a0f; --surface: #1a1a28; --border: #2a2a3d; --text: #e8e8f0; --muted: #9a9ab0;
    --accent: #7c5cfc; --up: #4cdb8a; --down: #fc5c5c;
    display: flex; flex-direction: column; height: 100%; box-sizing: border-box;
    background: var(--bg); color: var(--text);
    font: 13px/1.4 Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
.bmw[data-theme="light"] {
    --bg: #f4f4fb; --surface: #ffffff; --border: #e2e2ef; --text: #1a1a2e; --muted: #555570;
    --accent: #6a4ce0; --up: #2aaa66; --down: #d94444;
}
.bmw *, .bmw *::before, .bmw *::after { box-sizing: inherit; }
/* Thin themed scrollbars instead of the browser's default grey bar. */
.bmw, .bmw * { scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--muted) 45%, transparent) transparent; }
.bmw-header {
    display: flex; align-items: center; gap: 8px; padding: 8px 10px;
    background: var(--surface); border-bottom: 1px solid var(--border);
}
.bmw-title { flex: 1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bmw-updated { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.bmw-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
.bmw-dot[data-state="ok"] { background: var(--up); }
.bmw-dot[data-state="error"] { background: var(--down); }
.bmw-dot[data-state="loading"] { background: var(--accent); animation: bmw-pulse 1s ease-in-out infinite; }
@keyframes bmw-pulse { 50% { opacity: 0.3; } }
@media (prefers-reduced-motion: reduce) { .bmw-dot { animation: none !important; } }
.bmw-theme { position: relative; overflow: hidden; }
.bmw-theme > span {
    position: absolute;
    transition: transform 0.5s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.5s cubic-bezier(0.4, 0, 0.2, 1);
}
.bmw-sun { opacity: 0; transform: rotate(90deg) scale(0); }
.bmw-moon { opacity: 1; transform: rotate(0) scale(1); }
.bmw[data-theme="light"] .bmw-sun { opacity: 1; transform: rotate(0) scale(1); }
.bmw[data-theme="light"] .bmw-moon { opacity: 0; transform: rotate(-90deg) scale(0); }
@media (prefers-reduced-motion: reduce) { .bmw-theme > span { transition: none; } }
.bmw-icon {
    all: unset; cursor: pointer; display: grid; place-items: center;
    width: 22px; height: 22px; border-radius: 6px; color: var(--muted);
}
.bmw-icon:hover { background: var(--border); color: var(--text); }
.bmw-icon:focus-visible { outline: 2px solid var(--accent); }
.bmw-error {
    margin: 0; padding: 8px 10px; font-size: 12px; color: var(--down);
    background: color-mix(in srgb, var(--down) 14%, transparent); border-bottom: 1px solid var(--border);
}
.bmw-error[hidden] { display: none; }
.bmw-body { flex: 1; min-height: 0; overflow: auto; padding: 10px; display: flex; flex-direction: column; gap: 12px; }
.bmw-footer { padding: 8px 10px; border-top: 1px solid var(--border); background: var(--surface); }
.bmw-footer:empty { display: none; }

/* Building blocks for the site renderers. */
.bmw-section-title {
    margin: 0 0 4px; font-size: 11px; font-weight: 600; letter-spacing: 0.06em;
    text-transform: uppercase; color: var(--muted);
}
.bmw-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.bmw-row {
    display: flex; align-items: baseline; gap: 8px; padding: 6px 8px;
    background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
}
button.bmw-row { width: 100%; font: inherit; color: inherit; text-align: left; cursor: pointer; }
button.bmw-row:hover { border-color: var(--accent); }
button.bmw-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.bmw-item { display: flex; align-items: center; gap: 4px; }
.bmw-item > .bmw-row { flex: 1; min-width: 0; }
.bmw-link {
    all: unset; cursor: pointer; font-size: 11px; color: var(--accent); text-decoration: underline;
}
.bmw-link:focus-visible { outline: 2px solid var(--accent); }
.bmw-row-main { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.bmw-sub { display: block; font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; }
.bmw-num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.bmw-up { color: var(--up); }
.bmw-down { color: var(--down); }
.bmw-muted { color: var(--muted); }
.bmw-badge {
    display: inline-block; padding: 1px 8px; font-size: 11px; border-radius: 999px;
    border: 1px solid var(--border); color: var(--muted);
}
.bmw-badge[data-tone="up"] { color: var(--up); border-color: currentColor; }
.bmw-badge[data-tone="down"] { color: var(--down); border-color: currentColor; }
.bmw-badge[data-tone="accent"] { color: var(--accent); border-color: currentColor; }
.bmw-attention { animation: bmw-flash 0.8s ease-in-out 4; }
@keyframes bmw-flash { 50% { background: color-mix(in srgb, var(--up) 25%, var(--surface)); } }
@media (prefers-reduced-motion: reduce) { .bmw-attention { animation: none; } }
.bmw-clamp { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; margin: 0; }
.bmw-form { display: flex; gap: 6px; }
.bmw-input {
    flex: 1; min-width: 0; padding: 4px 8px; font: inherit; color: var(--text);
    background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
}
.bmw-input:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
.bmw-button {
    padding: 4px 10px; font: inherit; font-weight: 500; cursor: pointer;
    color: #fff; background: var(--accent); border: 0; border-radius: 6px;
}
.bmw-button:disabled { opacity: 0.5; cursor: default; }
.bmw-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.bmw-small {
    all: unset; cursor: pointer; padding: 1px 8px; font-size: 11px; border-radius: 999px;
    border: 1px solid var(--border); color: var(--muted);
}
.bmw-small[data-tone="down"] { color: var(--down); border-color: currentColor; }
.bmw-small[data-tone="accent"] { color: var(--accent); border-color: currentColor; }
.bmw-small:focus-visible { outline: 2px solid var(--accent); }
.bmw-segmented {
    display: inline-flex; gap: 2px; padding: 2px;
    background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
}
.bmw-segmented > button {
    all: unset; cursor: pointer; padding: 3px 10px; font-size: 12px; border-radius: 6px;
    color: var(--muted); font-variant-numeric: tabular-nums;
}
.bmw-segmented > button[aria-pressed="true"] {
    background: var(--surface); color: var(--text); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
}
.bmw-segmented > button:disabled { cursor: default; opacity: 0.5; }
.bmw-segmented > button:focus-visible { outline: 2px solid var(--accent); }
.bmw-spacer { flex: 1; }
.bmw-hint { margin: 0; font-size: 12px; color: var(--muted); }
.bmw-progress { height: 4px; border-radius: 999px; background: var(--border); overflow: hidden; }
.bmw-progress > span { display: block; height: 100%; background: var(--accent); transition: width 0.3s linear; }
/* The in-page panel sizes to its content up to 440px, then scrolls, until the user resizes it. */
.bmw[data-mode="panel"] { height: auto; min-height: 0; flex: 1 1 auto; }
.bmw[data-mode="panel"]:not([data-sized]) { max-height: ${WINDOW_SIZE.height}px; }
.bmw[data-mode="panel"] .bmw-header { cursor: move; touch-action: none; }
.bmw[data-mode="panel"] .bmw-header button { cursor: pointer; }
`;

export class HttpError extends Error {
    constructor(response) {
        super(`HTTP ${response.status} from ${new URL(response.url).pathname}`);
        this.name = "HttpError";
        this.status = response.status;
    }
}

export const fetchOk = async (url, init) => {
    const response = await fetch(url, init);
    if (!response.ok) throw new HttpError(response);
    return response;
};

// Tiny hyperscript helper bound to whichever document the widget lives in.
const createElementFactory =
    (doc) =>
    (tag, props = {}, ...children) => {
        const element = doc.createElement(tag);
        for (const [key, value] of Object.entries(props ?? {})) {
            if (value == null || value === false) continue;
            if (key.startsWith("on")) element.addEventListener(key.slice(2).toLowerCase(), value);
            else if (key === "class") element.className = value;
            else element.setAttribute(key, value === true ? "" : String(value));
        }
        const nodes = children.flat(Infinity).filter((child) => child != null && child !== false);
        element.append(...nodes.map((child) => (typeof child === "object" ? child : String(child))));
        return element;
    };

const adoptStyles = (target, win) => {
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(STYLES);
    target.adoptedStyleSheets = [sheet];
};

const sizeKey = (id, mode) => `${REGISTRY_KEY}:${id}:size:${mode}`;

const loadSize = (id, mode) => {
    const raw = localStorage.getItem(sizeKey(id, mode));
    if (!raw) return null;
    try {
        const { width, height } = JSON.parse(raw);
        return Number.isFinite(width) && Number.isFinite(height) ? { width, height } : null;
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        console.warn("[bookmarklet-widget] ignoring a saved size that isn't JSON", raw);
        return null;
    }
};

// Saves once the user stops resizing, not on every frame of the drag.
const sizeSaver = (id, mode) => {
    let timer = 0;
    return (width, height) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            localStorage.setItem(sizeKey(id, mode), JSON.stringify({ width: Math.round(width), height: Math.round(height) }));
        }, SAVE_SIZE_DELAY_MS);
    };
};

const THEME_KEY = `${REGISTRY_KEY}:theme`;

const currentTheme = () =>
    localStorage.getItem(THEME_KEY) ?? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");

const openPipContainer = async (title, id) => {
    const pip = await window.documentPictureInPicture.requestWindow(loadSize(id, "pip") ?? WINDOW_SIZE);
    pip.document.title = title;
    adoptStyles(pip.document, pip);
    const saveSize = sizeSaver(id, "pip");
    pip.addEventListener("resize", () => saveSize(pip.innerWidth, pip.innerHeight));
    return {
        mode: "pip",
        doc: pip.document,
        mount: pip.document.body,
        close: () => pip.close(),
        onClosed: (callback) => pip.addEventListener("pagehide", callback, { once: true }),
    };
};

// Lets the in-page panel be dragged by its header, kept inside the viewport.
const makeDraggable = (host, handle) => {
    handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || event.target.closest("button")) return;
        const box = host.getBoundingClientRect();
        const offset = { x: event.clientX - box.left, y: event.clientY - box.top };
        const move = (moveEvent) => {
            const left = Math.min(Math.max(moveEvent.clientX - offset.x, 0), window.innerWidth - box.width);
            const top = Math.min(Math.max(moveEvent.clientY - offset.y, 0), window.innerHeight - box.height);
            Object.assign(host.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
        };
        const stop = () => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", stop);
            handle.removeEventListener("pointercancel", stop);
        };
        handle.setPointerCapture(event.pointerId);
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", stop);
        handle.addEventListener("pointercancel", stop);
    });
};

// A native resize grip grows the box from its top-left corner, so a panel still anchored to the
// bottom-right would grow the wrong way. Pin it by top-left before any drag or resize starts.
const pinTopLeft = (host) => {
    const box = host.getBoundingClientRect();
    Object.assign(host.style, { left: `${box.left}px`, top: `${box.top}px`, right: "auto", bottom: "auto" });
};

// A panel inside the page. Used where PiP isn't available, or when the widget is set to it.
// It hides with the tab.
const openPanelContainer = (id) => {
    const host = document.createElement("div");
    const saved = loadSize(id, "panel");
    Object.assign(host.style, {
        position: "fixed",
        right: "16px",
        bottom: "16px",
        width: `${saved?.width ?? WINDOW_SIZE.width}px`,
        height: saved ? `${saved.height}px` : "",
        minWidth: `${MIN_PANEL.width}px`,
        minHeight: `${MIN_PANEL.height}px`,
        maxWidth: "calc(100vw - 32px)",
        maxHeight: "calc(100vh - 32px)",
        resize: "both",
        display: "flex",
        flexDirection: "column",
        zIndex: "2147483647",
        borderRadius: "12px",
        overflow: "hidden",
        boxShadow: "0 12px 40px rgba(0, 0, 0, 0.35)",
    });
    const shadow = host.attachShadow({ mode: "open" });
    adoptStyles(shadow, window);
    const mount = document.createElement("div");
    if (saved) mount.dataset.sized = "";
    shadow.append(mount);
    document.documentElement.append(host);

    host.addEventListener("pointerdown", () => pinTopLeft(host), { capture: true });
    const saveSize = sizeSaver(id, "panel");
    // The grip sets an inline height; until then the panel follows its content.
    const watcher = new ResizeObserver(() => {
        if (!host.style.height) return;
        mount.dataset.sized = "";
        saveSize(host.offsetWidth, host.offsetHeight);
    });
    watcher.observe(host);

    const closedCallbacks = [];
    return {
        mode: "panel",
        doc: document,
        mount,
        makeDraggable: (handle) => makeDraggable(host, handle),
        close: () => {
            watcher.disconnect();
            host.remove();
            closedCallbacks.forEach((callback) => callback());
        },
        onClosed: (callback) => closedCallbacks.push(callback),
    };
};

const pipSupported = () => "documentPictureInPicture" in window;

const openContainer = async (title, preferred, id) => {
    if (preferred === "pip" && pipSupported()) {
        try {
            return await openPipContainer(title, id);
        } catch (error) {
            // Usually NotAllowedError: no user gesture (e.g. run from the console).
            console.warn("[bookmarklet-widget] Picture-in-Picture refused, using an in-page panel", error);
        }
    }
    return openPanelContainer(id);
};

// Which container a switchable widget opens in, remembered per widget on this site.
const modeKey = (id) => `${REGISTRY_KEY}:${id}:mode`;
const preferredMode = (site) => (site.switchable ? (localStorage.getItem(modeKey(site.id)) ?? "pip") : "pip");

const formatTime = (date) =>
    date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * site: {
 *   id, title, intervalMs,
 *   host: RegExp the hostname must match, homeUrl: where to send people otherwise,
 *   fetchState({ manual }): Promise<state>   manual is false for background polls,
 *   render(state, { h, refresh }): Node | Node[],
 *   footer?({ h, refresh }): Node | Node[]   rendered once, survives refreshes (inputs live here),
 *   describeError?(error): string            friendlier message for known failures,
 *   subscribe?(onChange): unsubscribe         call onChange when the page changes, for widgets
 *                                             that watch the DOM instead of polling an API,
 *   switchable?: boolean                      adds a header button to move between a PiP window
 *                                             and a panel inside the page; the choice is remembered,
 * }
 */
export const createWidget = async (site) => {
    const registry = (window[REGISTRY_KEY] ??= {});
    // Clicking the bookmarklet again closes the widget.
    if (registry[site.id]) {
        registry[site.id].close();
        return;
    }
    if (!site.host.test(location.hostname)) {
        window.alert(`This widget runs on ${site.homeUrl}\nOpen it there, then click the bookmark again.`);
        return;
    }

    const container = await openContainer(site.title, preferredMode(site), site.id);
    registry[site.id] = container;
    const h = createElementFactory(container.doc);

    const dot = h("span", { class: "bmw-dot", "data-state": "loading" });
    const updated = h("span", { class: "bmw-updated" }, "loading…");
    const errorBanner = h("p", { class: "bmw-error", role: "alert", hidden: true });
    const body = h("main", { class: "bmw-body", "aria-live": "polite" });
    const footer = h("footer", { class: "bmw-footer" });

    let timer = 0;
    let failures = 0;
    let inFlight = false;
    let rerun = false;
    let closed = false;

    const schedule = () => {
        const delay = Math.min(site.intervalMs * 2 ** failures, MAX_BACKOFF_MS);
        timer = setTimeout(() => refresh({ manual: false }), delay);
    };

    // manual: the user asked for this (bookmarklet click, ↻, or an action inside the widget).
    const refresh = async ({ manual = true } = {}) => {
        clearTimeout(timer);
        if (closed) return;
        // A change that lands mid-refresh gets one follow-up refresh instead of being lost.
        if (inFlight) {
            rerun = true;
            return;
        }
        inFlight = true;
        dot.dataset.state = "loading";
        try {
            const state = await site.fetchState({ manual });
            if (closed) return;
            const nodes = [site.render(state, { h, refresh })].flat().filter((node) => node != null && node !== false);
            body.replaceChildren(...nodes);
            failures = 0;
            errorBanner.hidden = true;
            dot.dataset.state = "ok";
            updated.textContent = formatTime(new Date());
        } catch (error) {
            failures += 1;
            console.error(`[bookmarklet-widget:${site.id}]`, error);
            errorBanner.textContent = site.describeError?.(error) ?? error.message;
            errorBanner.hidden = false;
            dot.dataset.state = "error";
        } finally {
            inFlight = false;
        }
        if (closed) return;
        if (rerun) {
            rerun = false;
            refresh({ manual: false });
            return;
        }
        schedule();
    };

    const teardown = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        unsubscribe?.();
        delete registry[site.id];
    };

    // Reopens the widget in the other container. Runs inside the click, so PiP still has the
    // user gesture it needs.
    const switchMode = () => {
        const next = container.mode === "pip" ? "panel" : "pip";
        localStorage.setItem(modeKey(site.id), next);
        teardown();
        container.close();
        createWidget(site).catch((error) => console.error(`[bookmarklet-widget:${site.id}] could not reopen`, error));
    };

    const modeButton =
        site.switchable &&
        (container.mode === "pip"
            ? h("button", { class: "bmw-icon", title: "Show inside the page", "aria-label": "Show inside the page", onclick: switchMode }, "⤓")
            : pipSupported() &&
              h("button", { class: "bmw-icon", title: "Pop out into a floating window", "aria-label": "Pop out", onclick: switchMode }, "⧉"));

    const toggleTheme = () => {
        const next = container.mount.dataset.theme === "light" ? "dark" : "light";
        localStorage.setItem(THEME_KEY, next);
        container.mount.dataset.theme = next;
    };

    const header = h(
        "header",
        { class: "bmw-header" },
        dot,
        h("span", { class: "bmw-title" }, site.title),
        updated,
        h("button", { class: "bmw-icon", title: "Refresh now", "aria-label": "Refresh", onclick: () => refresh() }, "↻"),
        h(
            "button",
            { class: "bmw-icon bmw-theme", title: "Switch light or dark", "aria-label": "Toggle theme", onclick: toggleTheme },
            h("span", { class: "bmw-sun", "aria-hidden": "true" }, "☀"),
            h("span", { class: "bmw-moon", "aria-hidden": "true" }, "☾"),
        ),
        modeButton,
        h("button", { class: "bmw-icon", title: "Close", "aria-label": "Close", onclick: container.close }, "✕"),
    );

    if (site.footer) footer.append(...[site.footer({ h, refresh })].flat());
    container.mount.classList.add("bmw");
    container.mount.dataset.mode = container.mode;
    container.mount.dataset.theme = currentTheme();
    container.mount.append(header, errorBanner, body, footer);
    container.makeDraggable?.(header);

    const unsubscribe = site.subscribe?.(() => refresh({ manual: false }));
    container.onClosed(teardown);

    await refresh();
};
