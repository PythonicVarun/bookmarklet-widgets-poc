// bookmarklet: ✨ Gemini status
// about: On gemini.google.com. Whether the open chat is still answering, how long it took, and the start of the reply. Flashes when an answer lands while you're in another tab.
// added: 2026-12-21
// updated: 2026-12-21
import { createChatStatusWidget } from "./chat-status.js";

// Gemini's markup (checked 21 Dec 2026 against a live answer): each answer is a <model-response>
// with its text in <message-content>, and a "Stop response" button exists exactly while an answer
// streams. That button is the only generating signal: temporary chats never get the
// <message-actions> toolbar, so "no toolbar yet" would read as generating forever.
// document.title is "<chat title> - Google Gemini"; a temporary chat keeps the bare title and the
// bare /app path.

const TITLE_SUFFIX = / - Google Gemini$/;

createChatStatusWidget({
    id: "gemini-status",
    name: "Gemini",
    host: /^gemini\.google\.com$/,
    homeUrl: "https://gemini.google.com/app",
    responses: "model-response",
    text: "message-content",
    generating: 'button[aria-label*="Stop" i]',
    chatPath: /^\/app\/[0-9a-f]+/,
    readTitle: () =>
        TITLE_SUFFIX.test(document.title)
            ? document.title.replace(TITLE_SUFFIX, "")
            : "",
});
