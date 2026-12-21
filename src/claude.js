// bookmarklet: 🧡 Claude status
import { createChatStatusWidget } from "./chat-status.js";

// claude.ai's markup (from its usual DOM, not yet checked live): each answer is wrapped in an
// element carrying data-is-streaming, which reads "true" only while that answer is being written,
// so it doubles as the generating signal. The answer text sits in .font-claude-response (older
// builds: .font-claude-message). Chats live at /chat/<uuid>. document.title is
// "<chat title> - Claude", or the bare "Claude" on a new chat.

const TITLE_SUFFIX = / - Claude$/;

createChatStatusWidget({
    id: "claude-status",
    name: "Claude",
    host: /^claude\.ai$/,
    homeUrl: "https://claude.ai/new",
    responses: "[data-is-streaming]",
    text: ".font-claude-response, .font-claude-message",
    generating: '[data-is-streaming="true"]',
    chatPath: /^\/chat\/[0-9a-f-]+/,
    readTitle: () => (TITLE_SUFFIX.test(document.title) ? document.title.replace(TITLE_SUFFIX, "") : ""),
});
