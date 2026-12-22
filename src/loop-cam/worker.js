// Starts a worker from inline source. Meet enforces Trusted Types, so new Worker() only accepts
// a URL that came from a policy; without one it throws.

let policy = null;

export const startWorker = (source) => {
    policy ??= window.trustedTypes?.createPolicy("loop-cam-worker", { createScriptURL: (url) => url }) ?? {
        createScriptURL: (url) => url,
    };
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    try {
        return new Worker(policy.createScriptURL(url));
    } finally {
        URL.revokeObjectURL(url);
    }
};
