// bookmarklet: ✨ Gemini status
import { createWidget } from "./widget-shell.js";

// Reads the open Gemini tab's DOM, no API calls. Gemini's markup (checked 21 Dec 2026 against
// a live answer): each answer is a <model-response> with its text in <message-content>, and a
// "Stop response" button exists exactly while an answer streams. That button is the only
// generating signal: temporary chats never get the <message-actions> toolbar, so "no toolbar
// yet" would read as generating forever. document.title is "<chat title> - Google Gemini", and a
// temporary chat keeps the bare title and the bare /app path.

const TITLE_SUFFIX = / - Google Gemini$/;
const CHAT_PATH = /^\/app\/[0-9a-f]+/;
const STOP_BUTTON = 'button[aria-label*="Stop" i]';
const UNTITLED = "Untitled chat";
const SNIPPET_LENGTH = 280;
// Streaming changes the DOM constantly. Throttle, don't debounce, or nothing updates until the end.
const CHANGE_THROTTLE_MS = 400;
const POLL_FALLBACK_MS = 5000;

const readChat = () => {
    const responses = document.querySelectorAll("model-response");
    const last = responses[responses.length - 1];
    const text = last?.querySelector("message-content")?.innerText.trim() ?? "";
    const generating = Boolean(document.querySelector(STOP_BUTTON));
    const title = document.title.replace(TITLE_SUFFIX, "");
    return {
        path: location.pathname,
        inChat: CHAT_PATH.test(location.pathname) || responses.length > 0 || generating,
        title: title === document.title ? UNTITLED : title,
        answers: responses.length,
        generating,
        snippet: text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text,
    };
};

// Remembers state between reads: when the current answer started, when the last one finished,
// and whether it finished while the user was looking at another tab.
const tracker = { path: null, generatingSince: null, finishedAt: null, tookMs: null, unseen: false };

const resetTracker = (path) => Object.assign(tracker, { path, generatingSince: null, finishedAt: null, tookMs: null, unseen: false });

const track = (chat) => {
    if (chat.path !== tracker.path) resetTracker(chat.path);
    const now = Date.now();
    if (chat.generating && tracker.generatingSince === null) {
        Object.assign(tracker, { generatingSince: now, unseen: false });
    } else if (!chat.generating && tracker.generatingSince !== null) {
        Object.assign(tracker, {
            finishedAt: now,
            tookMs: now - tracker.generatingSince,
            generatingSince: null,
            unseen: document.hidden,
        });
    }
    if (!document.hidden) tracker.unseen = false;
    return { ...chat, ...tracker };
};

const fetchState = async () => track(readChat());

const subscribe = (onChange) => {
    let pending = 0;
    const throttled = () => {
        if (pending) return;
        pending = setTimeout(() => {
            pending = 0;
            onChange();
        }, CHANGE_THROTTLE_MS);
    };
    const observer = new MutationObserver(throttled);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    document.addEventListener("visibilitychange", throttled);
    return () => {
        observer.disconnect();
        document.removeEventListener("visibilitychange", throttled);
        clearTimeout(pending);
    };
};

const formatDuration = (ms) => {
    const seconds = Math.round(ms / 1000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const statusBadge = (h, state) => {
    if (state.generating) {
        return h("span", { class: "bmw-badge", "data-tone": "accent" }, `Generating… ${formatDuration(Date.now() - state.generatingSince)}`);
    }
    if (state.unseen) return h("span", { class: "bmw-badge", "data-tone": "up" }, "✓ Answer ready");
    return h("span", { class: "bmw-badge" }, "Idle");
};

const statusDetail = (state) => {
    if (state.generating) return "Still writing. Go do something else, this window will tell you.";
    if (state.finishedAt) return `Finished ${new Date(state.finishedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, took ${formatDuration(state.tookMs)}.`;
    return `${state.answers} answer(s) in this chat.`;
};

const render = (state, { h }) => {
    if (!state.inChat) return h("p", { class: "bmw-muted" }, "Open or start a chat in the Gemini tab and its status shows up here.");
    return [
        h(
            "section",
            { class: `bmw-row${state.unseen ? " bmw-attention" : ""}` },
            h(
                "span",
                { class: "bmw-row-main" },
                h("strong", {}, state.title),
                h("span", { class: "bmw-sub" }, statusDetail(state)),
            ),
            statusBadge(h, state),
        ),
        state.snippet &&
            h(
                "section",
                {},
                h("p", { class: "bmw-section-title" }, state.generating ? "Writing" : "Latest answer"),
                h("p", { class: "bmw-clamp" }, state.snippet),
            ),
    ].filter(Boolean);
};

createWidget({
    id: "gemini-status",
    title: "Gemini · status",
    intervalMs: POLL_FALLBACK_MS,
    host: /^gemini\.google\.com$/,
    homeUrl: "https://gemini.google.com/app",
    fetchState,
    render,
    subscribe,
}).catch((error) => console.error("[bookmarklet-widget:gemini-status] failed to start", error));
