// bookmarklet: 🧡 Claude status
// about: On claude.ai. Same as Gemini: still answering or done, how long it took, and the start of the reply.
// added: 2026-12-21
// updated: 2026-12-21
import { createChatStatusWidget } from "./chat-status.js";

// claude.ai's markup (checked 21 Dec 2026 on a saved chat): each answer is a
// [data-testid="assistant-message"] that also carries data-is-streaming="false"; it reads "true"
// while that answer is being written, so it doubles as the generating signal. The text sits in
// [data-reply-words] blocks; a reply with tool use has several, and the last one is the answer.
// The old .font-claude-response classes are gone. Chats live at /chat/<uuid>. document.title is
// "<chat title> - Claude" (also "Recents - Claude" etc. on other pages, but those have no answers
// and no /chat/ path, so the widget shows its "open a chat" hint there).

const TITLE_SUFFIX = / - Claude$/;

createChatStatusWidget({
    id: "claude-status",
    name: "Claude",
    host: /^claude\.ai$/,
    homeUrl: "https://claude.ai/new",
    responses: '[data-testid="assistant-message"]',
    text: '[data-reply-words="true"]',
    generating: '[data-testid="assistant-message"][data-is-streaming="true"]',
    chatPath: /^\/chat\/[0-9a-f-]+/,
    readTitle: () =>
        TITLE_SUFFIX.test(document.title)
            ? document.title.replace(TITLE_SUFFIX, "")
            : "",
});
