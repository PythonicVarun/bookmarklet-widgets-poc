import { createWidget } from "./widget-shell.js";

// Shared "is my AI chat still answering?" widget. Reads the open tab's DOM only, no API calls.
// Each site gives its selectors:
//   responses: every answer in the chat, in order
//   text:      the answer text inside one response, last match wins (omit to use the response itself)
//   generating: an element present exactly while an answer streams (often the stop button)
//   chatPath:  pathname of a saved chat
//   readTitle: the chat title, or "" when the page has none yet

const UNTITLED = "Untitled chat";
const SNIPPET_LENGTH = 280;
// Streaming changes the DOM constantly. Throttle, don't debounce, or nothing updates until the end.
const CHANGE_THROTTLE_MS = 400;
const POLL_FALLBACK_MS = 5000;

const snippetOf = (text) => (text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text);

const readChat = (site) => {
    const responses = document.querySelectorAll(site.responses);
    const last = responses[responses.length - 1];
    // The last match: a reply split by tool use (Claude) ends with the actual answer.
    const textNode = site.text ? [...(last?.querySelectorAll(site.text) ?? [])].pop() : last;
    const generating = Boolean(document.querySelector(site.generating));
    return {
        path: location.pathname,
        inChat: site.chatPath.test(location.pathname) || responses.length > 0 || generating,
        title: site.readTitle() || UNTITLED,
        answers: responses.length,
        generating,
        snippet: snippetOf(textNode?.innerText.trim() ?? ""),
    };
};

// Remembers state between reads: when the current answer started, when the last one finished,
// and whether it finished while the user was looking at another tab.
const createTracker = () => {
    const state = { path: null, generatingSince: null, finishedAt: null, tookMs: null, unseen: false };
    const reset = (path) => Object.assign(state, { path, generatingSince: null, finishedAt: null, tookMs: null, unseen: false });
    return (chat) => {
        if (chat.path !== state.path) reset(chat.path);
        const now = Date.now();
        if (chat.generating && state.generatingSince === null) {
            Object.assign(state, { generatingSince: now, unseen: false });
        } else if (!chat.generating && state.generatingSince !== null) {
            Object.assign(state, {
                finishedAt: now,
                tookMs: now - state.generatingSince,
                generatingSince: null,
                unseen: document.hidden,
            });
        }
        if (!document.hidden) state.unseen = false;
        return { ...chat, ...state };
    };
};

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

const createRender = (siteName) => (state, { h }) => {
    if (!state.inChat) return h("p", { class: "bmw-muted" }, `Open or start a chat in the ${siteName} tab and its status shows up here.`);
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

export const createChatStatusWidget = (site) => {
    const track = createTracker();
    return createWidget({
        id: site.id,
        title: `${site.name} · status`,
        intervalMs: POLL_FALLBACK_MS,
        host: site.host,
        homeUrl: site.homeUrl,
        fetchState: async () => track(readChat(site)),
        render: createRender(site.name),
        subscribe,
    }).catch((error) => console.error(`[bookmarklet-widget:${site.id}] failed to start`, error));
};
