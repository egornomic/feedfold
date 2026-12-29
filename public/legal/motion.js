let destination;

window.addEventListener("click", (event) => {
    // Keyboard activation has no click count. Keep that navigation instant.
    destination =
        event.detail > 0 ? event.target.closest("a")?.href : undefined;
});

window.addEventListener("pageswap", ({ activation, viewTransition }) => {
    if (!destination || activation?.entry.url !== destination) {
        viewTransition?.skipTransition();
    }
    destination = undefined;
});

function interruptTransition() {
    document.activeViewTransition?.skipTransition();
}

window.addEventListener("keydown", interruptTransition);
window.addEventListener("pointerdown", interruptTransition);
