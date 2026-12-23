const REVEAL_SAMPLES = 40;
// Starting at a real size caps the counter-scale at 20x; the early fade hides the pop.
const REVEAL_START_SCALE = 0.05;

function applyTheme() {
    const isLight =
        document.documentElement.classList.toggle("light-theme");
    localStorage.setItem("theme", isLight ? "light" : "dark");
}

// The snapshot box is the large viewport, not innerHeight (they differ with a mobile toolbar).
function largeViewport() {
    const probe = document.createElement("div");
    probe.style.cssText =
        "position:fixed;top:0;left:0;width:100lvw;height:100lvh;visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    const box = probe.getBoundingClientRect();
    probe.remove();
    return {
        width: Math.round(box.width) || window.innerWidth,
        height: Math.round(box.height) || window.innerHeight,
    };
}

// One axis of a cubic bezier whose first and last control values are 0 and 1.
const bezierAxis = (first, second, t) => {
    const u = 1 - t;
    return (
        3 * u * u * t * first + 3 * u * t * t * second + t * t * t
    );
};

// How far cubic-bezier(0.4, 0, 0.2, 1) has travelled at a fraction of its duration.
function easeAt(timeFraction) {
    let low = 0;
    let high = 1;
    for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (bezierAxis(0.4, 0.2, mid) < timeFraction) low = mid;
        else high = mid;
    }
    return bezierAxis(0, 1, (low + high) / 2);
}

// Both tracks come off the same samples, one the scale and one its reciprocal, so
// window x content stays 1 the whole way.
function scaleTrack(name, invert) {
    const steps = [];
    for (let i = 0; i <= REVEAL_SAMPLES; i++) {
        const t = i / REVEAL_SAMPLES;
        const scale =
            REVEAL_START_SCALE +
            (1 - REVEAL_START_SCALE) * easeAt(t);
        const value = invert ? 1 / scale : scale;
        const opacity = invert
            ? ""
            : `opacity:${Math.min(1, t / 0.1).toFixed(3)};`;
        steps.push(
            `${(t * 100).toFixed(3)}%{transform:scale(${value.toFixed(6)});${opacity}animation-timing-function:linear;}`,
        );
    }
    return `@keyframes ${name}{${steps.join("")}}`;
}

// The tracks depend on the curve alone, so they go in once and get reused.
function declareTracks() {
    if (document.getElementById("theme-reveal-keyframes")) return;
    const sheet = document.createElement("style");
    sheet.id = "theme-reveal-keyframes";
    sheet.textContent =
        scaleTrack("theme-reveal-window", false) +
        scaleTrack("theme-reveal-content", true);
    document.head.appendChild(sheet);
}

let activeReveal = null;

function toggleTheme(event) {
    const isTransitionable =
        document.startViewTransition &&
        !window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches;
    if (!isTransitionable) {
        applyTheme();
        return;
    }

    const view = largeViewport();
    // A keyboard press reports 0,0, so start those from the button itself.
    const fromPointer = event && event.detail > 0;
    const buttonBox = document
        .getElementById("theme-toggle")
        .getBoundingClientRect();
    const x = fromPointer
        ? event.clientX
        : buttonBox.left + buttonBox.width / 2;
    const y = fromPointer
        ? event.clientY
        : buttonBox.top + buttonBox.height / 2;
    const radius = Math.hypot(
        Math.max(x, view.width - x),
        Math.max(y, view.height - y),
    );

    const root = document.documentElement;
    root.style.setProperty("--reveal-x", `${x}px`);
    root.style.setProperty("--reveal-y", `${y}px`);
    root.style.setProperty("--reveal-radius", `${radius}px`);
    root.style.setProperty(
        "--reveal-viewport-width",
        `${view.width}px`,
    );
    root.style.setProperty(
        "--reveal-viewport-height",
        `${view.height}px`,
    );
    declareTracks();

    // Second click mid-sweep: end the first reveal rather than stacking two.
    if (activeReveal) activeReveal.skipTransition();

    root.style.viewTransitionName = "theme-out";
    const reveal = document.startViewTransition(() => {
        applyTheme();
        root.style.viewTransitionName = "theme-in";
    });
    activeReveal = reveal;

    // `ready` rejects when the browser drops the transition; the theme applied anyway.
    reveal.ready.catch((error) => {
        console.debug(
            "Theme reveal was cut short, the theme is applied",
            error,
        );
    });

    reveal.finished
        .catch((error) => {
            console.warn(
                "Theme reveal did not finish cleanly",
                error,
            );
        })
        .finally(() => {
            root.style.viewTransitionName = "";
            if (activeReveal === reveal) activeReveal = null;
        });
}
