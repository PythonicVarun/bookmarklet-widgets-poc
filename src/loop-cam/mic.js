// Reads Meet's own microphone state, so the widget can warn when a clip or the card is showing
// while people can still hear you.
//
// Meet mutes by disabling its audio tracks, which the widget can't see until the first toggle,
// so the source of truth is Meet's mic button: it and the camera button carry data-is-muted,
// mic first. Class names and ids are obfuscated; jsname is the steadiest handle, with button
// order as the fallback. Checked 22 Dec 2026.

const MIC_JSNAME = "hw0c9";

const findMicButton = () => {
    const buttons = [...document.querySelectorAll("button[data-is-muted]")];
    const byName = buttons.find((button) => button.getAttribute("jsname") === MIC_JSNAME);
    // Order only tells mic from camera when both are there.
    return byName ?? (buttons.length >= 2 ? buttons[0] : null);
};

/** true when Meet's mic is on, false when muted, null when the button can't be found. */
export const micIsOn = () => {
    const button = findMicButton();
    return button ? button.getAttribute("data-is-muted") === "false" : null;
};

/** Presses Meet's own mic button, the same as clicking it. Returns false if it isn't there. */
export const muteMic = () => {
    const button = findMicButton();
    if (!button || button.getAttribute("data-is-muted") === "true") return false;
    button.click();
    return true;
};

/** Calls onChange whenever Meet's mute buttons flip. Returns a function that stops watching. */
export const watchMic = (onChange) => {
    const observer = new MutationObserver(onChange);
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-is-muted"] });
    return () => observer.disconnect();
};
