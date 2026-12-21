// bookmarklet: 📬 Gmail unread
import { createWidget, HttpError } from "./widget-shell.js";

const ACCOUNT_PATTERN = /\/mail\/u\/(\d+)/;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * 60;

// Which signed-in account this tab is (the n in /mail/u/n/), so the feed matches the inbox on screen.
const accountIndex = () => location.pathname.match(ACCOUNT_PATTERN)?.[1] ?? "0";
const feedUrl = () => `${location.origin}/mail/u/${accountIndex()}/feed/atom`;

// fetch() + DOMParser would trip Gmail's Trusted Types (parseFromString is a sink). An XHR
// with responseType "document" parses the XML without going through one.
const fetchXml = (url) =>
    new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("GET", url);
        request.responseType = "document";
        request.overrideMimeType("text/xml");
        request.onload = () => {
            if (request.status !== 200) reject(new HttpError({ status: request.status, url: request.responseURL || url }));
            else resolve(request.responseXML);
        };
        request.onerror = () => reject(new Error(`Network error while fetching ${url}`));
        request.send();
    });

// Atom 0.3 lives in its own namespace, so match on local names only.
const firstText = (parent, name) => parent?.getElementsByTagNameNS("*", name)[0]?.textContent.trim() ?? "";

const parseEntry = (entry) => {
    const author = entry.getElementsByTagNameNS("*", "author")[0];
    const href = entry.getElementsByTagNameNS("*", "link")[0]?.getAttribute("href") ?? "";
    return {
        subject: firstText(entry, "title") || "(no subject)",
        snippet: firstText(entry, "summary"),
        from: firstText(author, "name") || firstText(author, "email") || "Unknown sender",
        receivedAt: new Date(firstText(entry, "issued") || firstText(entry, "modified")),
        messageId: href ? new URL(href).searchParams.get("message_id") : null,
        href,
    };
};

const parseFeed = (doc) => {
    if (doc?.documentElement?.localName !== "feed") {
        throw new Error("Gmail didn't send the unread feed back. Check you're signed in to this account.");
    }
    const mails = [...doc.getElementsByTagNameNS("*", "entry")].map(parseEntry);
    const total = Number(firstText(doc.documentElement, "fullcount")) || mails.length;
    return { total, mails };
};

const fetchState = async () => parseFeed(await fetchXml(feedUrl()));

const formatAge = (date) => {
    const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
    if (Number.isNaN(minutes)) return "";
    if (minutes < MINUTES_PER_HOUR) return `${minutes}m`;
    if (minutes < MINUTES_PER_DAY) return `${Math.round(minutes / MINUTES_PER_HOUR)}h`;
    return `${Math.round(minutes / MINUTES_PER_DAY)}d`;
};

// A hash change keeps Gmail's single-page app alive. A full navigation would reload the tab
// and take the widget down with it.
const openMail = (mail) => {
    if (mail.messageId) location.hash = `#all/${mail.messageId}`;
    else window.open(mail.href, "_blank", "noopener");
};

const renderMail = (h, mail) =>
    h(
        "li",
        {},
        h(
            "button",
            { class: "bmw-row", title: mail.snippet, onclick: () => openMail(mail) },
            h("span", { class: "bmw-row-main" }, h("strong", {}, mail.from), h("span", { class: "bmw-sub" }, mail.subject)),
            h("span", { class: "bmw-num bmw-muted" }, formatAge(mail.receivedAt)),
        ),
    );

const render = ({ total, mails }, { h }) => {
    if (mails.length === 0) return h("p", { class: "bmw-muted" }, "Nothing unread. Inbox zero.");
    const heading = total > mails.length ? `${total} unread · latest ${mails.length}` : `${total} unread`;
    return [
        h("p", { class: "bmw-section-title" }, heading),
        h("ul", { class: "bmw-list" }, mails.map((mail) => renderMail(h, mail))),
    ];
};

const describeError = (error) =>
    error instanceof HttpError && [401, 403].includes(error.status)
        ? `Gmail refused the feed for account u/${accountIndex()}. Reload Gmail, you may be signed out.`
        : error.message;

createWidget({
    id: "gmail-unread",
    title: "Gmail · unread",
    intervalMs: 60_000,
    host: /^mail\.google\.com$/,
    homeUrl: "https://mail.google.com/",
    fetchState,
    render,
    describeError,
}).catch((error) => console.error("[bookmarklet-widget:gmail-unread] failed to start", error));
