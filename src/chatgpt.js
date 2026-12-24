// bookmarklet: 🤖 ChatGPT status
// about: On chatgpt.com. Same as Gemini: still answering or done, how long it took, and the start of the reply.
// added: 2026-12-21
// updated: 2026-12-21
import { createChatStatusWidget } from "./chat-status.js";

// ChatGPT's markup (checked 21 Dec 2026 on a saved chat): each answer is a
// [data-turn-response="answer"] with its text in [data-response-body] (the answer element also
// holds a hidden "ChatGPT said:" label). The old data-message-author-role / stop-button testids
// are gone. Saved chats live at /c/<uuid> (or /g/<gpt>/c/<uuid> inside a custom GPT).
// document.title is the chat title, or the bare "ChatGPT" on a new or temporary chat.

const BARE_TITLE = "ChatGPT";

createChatStatusWidget({
    id: "chatgpt-status",
    name: "ChatGPT",
    host: /^(chatgpt\.com|chat\.openai\.com)$/,
    homeUrl: "https://chatgpt.com/",
    responses: '[data-turn-response="answer"]',
    text: "[data-response-body]",
    generating: 'button[aria-label*="Stop" i]',
    chatPath: /\/c\/[0-9a-f-]+/,
    readTitle: () => (document.title === BARE_TITLE ? "" : document.title),
});
