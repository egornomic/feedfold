import type { WEB_FEED_MESSAGES } from "../../../../shared/web-feed-messages.js";

// The sandboxed preview runs this function on its own. Pass all data as
// arguments so the page needs no imports, network access or app globals.
export function installPicker(
    messages: typeof WEB_FEED_MESSAGES & { messageToken: string },
) {
    const instructions = document.createElement("p");
    instructions.id = "feedfold-picker-instructions";
    instructions.textContent =
        "Choose entries for this feed. Page controls are disabled. " +
        "Use the arrow keys to move, Enter or Space to select a group, " +
        "and Escape to clear the selection.";
    Object.assign(instructions.style, {
        position: "absolute",
        width: "1px",
        height: "1px",
        padding: "0",
        margin: "-1px",
        overflow: "hidden",
        clip: "rect(0, 0, 0, 0)",
        whiteSpace: "nowrap",
        border: "0",
    });
    document.body.prepend(instructions);

    const selector = "[data-feedfold-candidates]";
    const candidates = new Map<HTMLButtonElement, string[]>();
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
        const ids = element.dataset.feedfoldCandidates ?? "";
        const visibleName = (
            element.getAttribute("aria-label") ||
            element.querySelector("h1, h2, h3, h4, h5, h6")?.textContent ||
            element.textContent ||
            ""
        )
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120);
        const style = getComputedStyle(element);
        if (style.display === "contents") {
            // Each entry needs its own box for the selectable area.
            element.style.display = "block";
        }
        if (style.position === "static") {
            element.style.position = "relative";
        }
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.feedfoldCandidates = ids;
        element.removeAttribute("data-feedfold-candidates");
        button.setAttribute(
            "aria-label",
            visibleName
                ? `Choose the entry group represented by ${visibleName}`
                : "Choose this entry group for the feed",
        );
        button.setAttribute("aria-describedby", instructions.id);
        button.setAttribute("aria-pressed", "false");
        // Paint a section's control behind its entries so it cannot intercept
        // a click on a more specific group inside it.
        if (element.querySelector(selector)) {
            element.prepend(button);
        } else {
            element.append(button);
        }
        candidates.set(button, ids.split(/\s+/));
    }

    const buttons = [...candidates.keys()];
    let active: string | null = null;
    const picker = {
        highlight(candidateId: string | null) {
            active = candidateId;
            for (const [button, ids] of candidates) {
                const selected =
                    candidateId !== null && ids.includes(candidateId);
                button.toggleAttribute("data-feedfold-highlighted", selected);
                button.setAttribute("aria-pressed", String(selected));
            }
        },
        select(button: HTMLButtonElement | null) {
            const ids = button ? candidates.get(button) : undefined;
            const candidateId =
                active && ids?.includes(active) ? active : (ids?.[0] ?? null);
            picker.highlight(candidateId);
            parent.postMessage(
                {
                    type: messages.select,
                    messageToken: messages.messageToken,
                    candidateId,
                },
                "*",
            );
        },
        button(target: EventTarget | null) {
            return target instanceof HTMLButtonElement && candidates.has(target)
                ? target
                : null;
        },
    };

    window.addEventListener("message", (event) => {
        const data = event.data;
        if (
            event.source === parent &&
            data?.type === messages.highlight &&
            data.messageToken === messages.messageToken
        ) {
            picker.highlight(
                typeof data.candidateId === "string" ? data.candidateId : null,
            );
        }
    });
    for (const name of ["submit", "auxclick", "dragstart", "drop"]) {
        window.addEventListener(name, (event) => event.preventDefault(), true);
    }
    let pointer: PointerEvent | null = null;
    window.addEventListener(
        "pointerdown",
        (event) => {
            pointer = event;
        },
        true,
    );
    window.addEventListener(
        "pointerup",
        (event) => {
            const start = pointer;
            pointer = null;
            const button = picker.button(event.target);
            if (
                button &&
                start &&
                start.target === button &&
                start.pointerId === event.pointerId &&
                Math.hypot(
                    event.clientX - start.clientX,
                    event.clientY - start.clientY,
                ) <= 8
            ) {
                picker.select(button);
            }
        },
        true,
    );
    window.addEventListener(
        "click",
        (event) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            const button = picker.button(event.target);
            // Pointer activation was handled on release. Keep native button
            // activation for keyboards and assistive technology.
            if (button && event.detail === 0) {
                picker.select(button);
            }
        },
        true,
    );
    window.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                picker.select(null);
                return;
            }
            const button = picker.button(event.target);
            if (
                !button ||
                !["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(
                    event.key,
                )
            ) {
                return;
            }
            event.preventDefault();
            const offset =
                event.key === "ArrowDown" || event.key === "ArrowRight"
                    ? 1
                    : -1;
            buttons[
                (buttons.indexOf(button) + offset + buttons.length) %
                    buttons.length
            ]?.focus();
        },
        true,
    );
}
