import type { CSSProperties } from "react";
import { Toaster } from "sonner";

const TOASTER_OFFSET = {
    top: "max(var(--space-16), env(safe-area-inset-top, 0px))",
    right: "max(var(--space-16), env(safe-area-inset-right, 0px))",
    bottom: "max(var(--space-16), env(safe-area-inset-bottom, 0px))",
    left: "max(var(--space-16), env(safe-area-inset-left, 0px))",
};
const TOASTER_STYLE = {
    "--width": "min(430px, calc(100vw - 32px))",
    "--border-radius": "var(--radius-md)",
    zIndex: "var(--z-toast)",
    fontFamily: "var(--font-ui)",
} as CSSProperties;
const TOAST_STYLE: CSSProperties = {
    minHeight: 0,
    gap: "var(--space-8)",
    padding: "var(--space-8) var(--space-12)",
    border: "var(--control-border)",
    borderRadius: "var(--radius-md)",
    background: "var(--surface)",
    color: "var(--text)",
    boxShadow: "0 4px 8px rgb(from var(--bg) r g b / 28%)",
    fontFamily: "var(--font-ui)",
    fontSize: "var(--type-body)",
    fontWeight: "var(--weight-semibold)",
};

export function ReaderToaster() {
    return (
        <Toaster
            theme="system"
            position="bottom-right"
            offset={TOASTER_OFFSET}
            mobileOffset={TOASTER_OFFSET}
            duration={2800}
            gap={8}
            style={TOASTER_STYLE}
            toastOptions={{
                classNames: { title: "sonner-toast-title" },
                style: TOAST_STYLE,
            }}
        />
    );
}
