let destination;

window.addEventListener("click", (event) => {
    // Keyboard activation has no click count. Keep that navigation instant.
    destination =
        event.detail > 0 ? event.target.closest("a")?.href : undefined;
});

window.addEventListener("pageswap", ({ activation, viewTransition }) => {
    const next = activation?.entry.url;
    const animate =
        next &&
        next === destination &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches;
    destination = undefined;
    if (!viewTransition || animate) {
        return;
    }
    if (next !== document.querySelector("header .brand").href) {
        skipTransition(viewTransition);
        return;
    }
    // Keep one still snapshot for keyboard, history, and reduced-motion returns.
    document.documentElement.dataset.instant = "";
    viewTransition.finished.then(() => {
        delete document.documentElement.dataset.instant;
    });
});

function skipTransition(transition) {
    if (!transition) {
        return;
    }
    transition.skipTransition();
    void transition.ready.catch((error) => {
        if (error.name !== "AbortError") {
            throw error;
        }
    });
}

const interruptTransition = () => skipTransition(document.activeViewTransition);
window.addEventListener("keydown", interruptTransition);
window.addEventListener("pointerdown", interruptTransition);
