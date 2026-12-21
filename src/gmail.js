// bookmarklet: 📬 Gmail follow-ups
import { createWidget, fetchOk, HttpError } from "./widget-shell.js";

// Gmail's web app searches through an undocumented endpoint, /sync/u/<n>/i/bv, that needs
// four session headers (XSRF token and friends) we can't read from the page. So we borrow
// them: hook XHR, let Gmail make one search, keep its URL + headers + body as a template,
// then replay it with our own queries. Expect this to break when Gmail ships changes.

const SEARCH_ENDPOINT = /\/sync\/u\/\d+\/i\/bv/;
const TEMPLATE_KEY = "__bmwGmailSearchTemplate";
const HOOK_FLAG = "__bmwGmailHooked";
const CONNECT_TIMEOUT_MS = 8000;
const POLL_STEP_MS = 200;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const FOLLOW_UP_AFTER_MS = 2 * DAY_MS;
// Search matches per message but returns whole threads, so in:sent gives every recent
// conversation I've written in, with all its messages. Who sent the last one decides the list:
// them means it needs my reply, me (and old enough) means I'm waiting on them. Measured on a
// real inbox, "last message isn't mine" on in:inbox alone gave 28 hits, almost all notifications.
const QUERIES = {
    conversations: "in:sent newer_than:30d",
    unread: "in:inbox is:unread",
};

// Gmail's newer URL ids: base64 of the thread key ("thread-f:123…"), re-read as a base-40
// number over a consonants-only alphabet. Legacy hex ids no longer open threads.
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL_ID_ALPHABET = "BCDFGHJKLMNPQRSTVWXZbcdfghjklmnpqrstvwxz";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const toUrlId = (threadKey) => {
    let value = 0n;
    for (const char of btoa(threadKey).replace(/=+$/, "")) value = value * 64n + BigInt(BASE64.indexOf(char));
    let id = "";
    for (; value > 0n; value /= 40n) id = URL_ID_ALPHABET[Number(value % 40n)] + id;
    return id;
};

// A hash change keeps Gmail's single-page app alive. A full navigation would reload the tab
// and take the widget down with it.
const openThread = (thread) => {
    location.hash = `#inbox/${toUrlId(thread.key)}`;
};

const toSearchHash = (query) => `#search/${encodeURIComponent(query).replace(/%20/g, "+")}`;

const installRequestHook = () => {
    const proto = XMLHttpRequest.prototype;
    if (proto[HOOK_FLAG]) return;
    proto[HOOK_FLAG] = true;
    const { open, setRequestHeader, send } = proto;
    proto.open = function (method, url, ...rest) {
        this.__bmwRequest = { url: String(url), headers: {} };
        return open.call(this, method, url, ...rest);
    };
    proto.setRequestHeader = function (name, value) {
        if (this.__bmwRequest) this.__bmwRequest.headers[name] = value;
        return setRequestHeader.call(this, name, value);
    };
    proto.send = function (body) {
        const request = this.__bmwRequest;
        if (request && SEARCH_ENDPOINT.test(request.url) && typeof body === "string") {
            window[TEMPLATE_KEY] = { ...request, body };
        }
        return send.call(this, body);
    };
};

const waitForTemplate = async (timeoutMs) => {
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(POLL_STEP_MS)) {
        if (window[TEMPLATE_KEY]) return window[TEMPLATE_KEY];
    }
    return null;
};

// Gmail doesn't search while idle, so make it run one: flip to a search view, grab the
// request, step back. The random negative term dodges Gmail's cache of recent searches.
const provokeSearch = async () => {
    location.hash = toSearchHash(`${QUERIES.conversations} -bmw${Date.now()}`);
    const template = await waitForTemplate(CONNECT_TIMEOUT_MS);
    history.back();
    return template;
};

const getTemplate = async ({ manual }) => {
    installRequestHook();
    if (window[TEMPLATE_KEY]) return window[TEMPLATE_KEY];
    // Background polls never move the user's Gmail view. They wait for a manual refresh.
    const template = manual ? await provokeSearch() : null;
    if (!template) throw new Error("Not connected to Gmail's search yet. Click ↻, or run any search in Gmail.");
    return template;
};

// Field positions in the bv response, found by comparing against Gmail's own list view:
// response[2][i][0] is a thread: [0] subject, [2] last message time (ms), [3] key
// ("thread-f:…" / "thread-a:…"), [4] messages oldest first. A message: [0] key, where
// "msg-a:" means I sent it and "msg-f:" means I received it, [1] [_, email, name].
const toThread = (raw) => {
    const messages = raw[4] ?? [];
    const last = messages.at(-1) ?? [];
    return {
        key: raw[3],
        subject: raw[0] || "(no subject)",
        lastAt: Number(raw[2]),
        lastFromMe: String(last[0]).startsWith("msg-a:"),
        lastSender: last[1]?.[2] || last[1]?.[1] || "Unknown sender",
        messageCount: messages.length,
    };
};

const parseThreads = (text) => {
    const data = JSON.parse(text.slice(text.indexOf("[")));
    return (data[2] ?? []).map(([thread]) => toThread(thread));
};

const runSearch = async (template, query) => {
    const body = JSON.parse(template.body);
    body[0][3] = query;
    const response = await fetchOk(template.url, { method: "POST", headers: template.headers, body: JSON.stringify(body) });
    return parseThreads(await response.text());
};

const fetchState = async ({ manual }) => {
    const template = await getTemplate({ manual });
    try {
        const [conversations, unread] = await Promise.all(
            [QUERIES.conversations, QUERIES.unread].map((query) => runSearch(template, query)),
        );
        const now = Date.now();
        return {
            needsReply: conversations.filter((thread) => !thread.lastFromMe),
            awaiting: conversations.filter((thread) => thread.lastFromMe && now - thread.lastAt > FOLLOW_UP_AFTER_MS),
            unread,
        };
    } catch (error) {
        // A rejected token won't come back to life, so drop it and reconnect next time.
        if (error instanceof HttpError) delete window[TEMPLATE_KEY];
        throw error;
    }
};

const formatAge = (timestamp) => {
    const elapsed = Math.max(0, Date.now() - timestamp);
    if (Number.isNaN(elapsed)) return "";
    if (elapsed < HOUR_MS) return `${Math.round(elapsed / MINUTE_MS)}m`;
    if (elapsed < DAY_MS) return `${Math.round(elapsed / HOUR_MS)}h`;
    return `${Math.round(elapsed / DAY_MS)}d`;
};

const renderThread = (h, thread, label) =>
    h(
        "li",
        {},
        h(
            "button",
            { class: "bmw-row", title: thread.subject, onclick: () => openThread(thread) },
            h("span", { class: "bmw-row-main" }, h("strong", {}, label), h("span", { class: "bmw-sub" }, thread.subject)),
            h("span", { class: "bmw-num bmw-muted" }, formatAge(thread.lastAt)),
        ),
    );

const renderSection = (h, title, threads, emptyText, labelOf) =>
    h(
        "section",
        {},
        h("p", { class: "bmw-section-title" }, `${title} · ${threads.length}`),
        threads.length === 0
            ? h("p", { class: "bmw-muted" }, emptyText)
            : h("ul", { class: "bmw-list" }, threads.map((thread) => renderThread(h, thread, labelOf(thread)))),
    );

const render = ({ needsReply, awaiting, unread }, { h }) => [
    renderSection(h, "Needs your reply", needsReply, "Nobody's waiting on you.", (thread) => thread.lastSender),
    renderSection(h, "Waiting on them", awaiting, "No replies overdue.", (thread) => `${thread.messageCount} message(s), you sent last`),
    renderSection(h, "Unread", unread, "Nothing unread.", (thread) => thread.lastSender),
];

const describeError = (error) =>
    error instanceof HttpError
        ? `Gmail rejected the request (${error.status}), its session token probably changed. Click ↻ to reconnect.`
        : error.message;

createWidget({
    id: "gmail-follow-ups",
    title: "Gmail · follow-ups",
    intervalMs: 60_000,
    host: /^mail\.google\.com$/,
    homeUrl: "https://mail.google.com/",
    fetchState,
    render,
    describeError,
}).catch((error) => console.error("[bookmarklet-widget:gmail-follow-ups] failed to start", error));
