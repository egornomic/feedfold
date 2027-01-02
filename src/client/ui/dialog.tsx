import { Dialog } from "@base-ui/react/dialog";
import { AlertTriangle } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type AnimationOrigin, setTriggerOrigin } from "./motion.js";
import "./dialog.css";

export function useDialog(
    onClosed: () => void,
    {
        autoOpen = true,
        openRequest,
    }: { autoOpen?: boolean; openRequest?: object | undefined } = {},
) {
    const [isOpen, setIsOpen] = useState(autoOpen);
    const [origin, setOrigin] = useState<AnimationOrigin>();
    const dialogRef = useRef<HTMLDivElement>(null);
    const open = useCallback((triggerOrigin?: AnimationOrigin) => {
        setOrigin(triggerOrigin);
        setIsOpen(true);
    }, []);
    const close = useCallback(() => setIsOpen(false), []);

    // biome-ignore lint/correctness/useExhaustiveDependencies: A new request reopens a dialog that is still fading out.
    useLayoutEffect(() => {
        if (autoOpen) {
            open();
        }
    }, [autoOpen, open, openRequest]);

    return { isOpen, setIsOpen, dialogRef, open, close, onClosed, origin };
}

export function Modal({
    dialog,
    dismissible = true,
    outsideDismiss = false,
    className,
    children,
    origin = dialog.origin,
    ...props
}: Omit<Dialog.Popup.Props, "className"> & {
    dialog: Pick<ReturnType<typeof useDialog>, "isOpen" | "dialogRef"> &
        Partial<Pick<ReturnType<typeof useDialog>, "onClosed" | "origin">> & {
            setIsOpen: (open: boolean) => void;
        };
    dismissible?: boolean;
    outsideDismiss?: boolean;
    className: string;
    origin?: AnimationOrigin | undefined;
}) {
    const { dialogRef, isOpen } = dialog;
    const attachPopup = useCallback(
        (element: HTMLDivElement | null) => {
            dialogRef.current = element;
            if (element && isOpen) {
                setTriggerOrigin(element, origin);
            }
        },
        [dialogRef, isOpen, origin],
    );
    return (
        <Dialog.Root
            open={isOpen}
            onOpenChange={(open, details) => {
                if (!open && !dismissible) {
                    details.cancel();
                } else {
                    dialog.setIsOpen(open);
                }
            }}
            onOpenChangeComplete={(open) => {
                if (!open) {
                    dialog.onClosed?.();
                }
            }}
            disablePointerDismissal={!outsideDismiss || !dismissible}
        >
            <Dialog.Portal>
                <Dialog.Backdrop
                    className={`dialog-backdrop${
                        className === "image-lightbox"
                            ? " image-lightbox-backdrop"
                            : ""
                    }`}
                />
                <Dialog.Popup
                    ref={attachPopup}
                    className={`dialog-popup ${className}`}
                    inert={!isOpen}
                    initialFocus={(type) =>
                        type === "touch"
                            ? dialogRef.current
                            : (dialogRef.current?.querySelector<HTMLElement>(
                                  "[data-dialog-initial-focus]",
                              ) ?? true)
                    }
                    {...props}
                >
                    {children}
                </Dialog.Popup>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

export function DialogError({ message }: { message: string }) {
    return (
        <p className="management-dialog-error with-inline-icon" role="alert">
            <AlertTriangle aria-hidden="true" size={16} />
            {message}
        </p>
    );
}
