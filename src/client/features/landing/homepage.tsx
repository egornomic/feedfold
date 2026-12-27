import { useQuery } from "@tanstack/react-query";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { BrandIdentity } from "../../ui/brand";
import { LegalLinks } from "../../ui/legal-links";
import { screenQuery } from "../../ui/loading";
import {
    type AnimationOrigin,
    interactionMotionIsInstant,
    triggerCenter,
} from "../../ui/motion";
import { SessionLoading } from "../../ui/startup";

// Sign-in still works if the illustration fails to download.
function SignInOnly({ children }: { children: ReactNode }) {
    return (
        <main className="startup-page">
            <div className="form-stack">
                <BrandIdentity />
                {children}
                <LegalLinks />
            </div>
        </main>
    );
}

export function Homepage({
    blocked,
    pending,
    onSignIn,
}: {
    blocked: boolean;
    pending: boolean;
    onSignIn: (origin: AnimationOrigin) => void;
}) {
    const edition = useQuery(
        screenQuery("rain-edition", () => import("./rain/rain-edition")),
    );
    const Cover = edition.isError ? SignInOnly : edition.data?.default;
    const signInRef = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
        if (Cover && !blocked && interactionMotionIsInstant()) {
            signInRef.current?.focus();
        }
    }, [blocked, Cover]);

    if (!Cover) {
        return <SessionLoading />;
    }
    return (
        <Cover blocked={blocked}>
            <button
                ref={signInRef}
                className={
                    edition.isError
                        ? "primary-button homepage-sign-in"
                        : "homepage-sign-in"
                }
                type="button"
                aria-haspopup="dialog"
                aria-busy={pending}
                disabled={pending}
                onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    onSignIn(triggerCenter(event.currentTarget));
                }}
            >
                Sign in
                {pending ? (
                    <LoaderCircle
                        className="spin"
                        size={18}
                        aria-hidden="true"
                    />
                ) : (
                    <ArrowRight size={20} aria-hidden="true" />
                )}
            </button>
        </Cover>
    );
}
