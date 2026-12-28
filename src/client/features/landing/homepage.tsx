import { useQuery } from "@tanstack/react-query";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { BrandIdentity } from "../../ui/brand";
import { LegalLinks } from "../../ui/legal-links";
import { screenQuery } from "../../ui/loading";
import { interactionMotionIsInstant } from "../../ui/motion";
import { SessionLoading } from "../../ui/startup";
import "./entry.css";

export function Homepage({
    stage,
    pending,
    onSignIn,
    children,
}: {
    stage: "cover" | "login" | "join" | "onboarding";
    pending: boolean;
    onSignIn: () => void;
    children: ReactNode;
}) {
    const edition = useQuery(
        screenQuery("rain-edition", () => import("./rain/rain-edition")),
    );
    const Cover = edition.data?.default;
    const Icon = pending ? LoaderCircle : ArrowRight;
    const signInRef = useRef<HTMLButtonElement>(null);
    const page = useRef<HTMLElement>(null);
    const showCover = stage === "cover";
    useLayoutEffect(() => {
        if (page.current) {
            page.current.scrollTop = 0;
        }
        if (stage === "cover" && interactionMotionIsInstant()) {
            signInRef.current?.focus();
        }
    }, [stage]);

    if (showCover && edition.isPending) {
        return <SessionLoading />;
    }
    const signIn = (
        <button
            ref={signInRef}
            className={
                edition.isError
                    ? "primary-button homepage-sign-in"
                    : "homepage-sign-in"
            }
            type="button"
            aria-busy={pending}
            disabled={pending}
            onClick={onSignIn}
        >
            Sign in
            <Icon
                className={pending ? "spin" : undefined}
                size={pending ? 18 : 20}
                aria-hidden="true"
            />
        </button>
    );
    return (
        <main className="entry" ref={page}>
            <div className="entry-page" data-stage={stage}>
                {Cover ? (
                    <Cover blocked={!showCover} pending={pending}>
                        {signIn}
                    </Cover>
                ) : showCover ? (
                    <div className="startup-page">
                        <div className="form-stack">
                            <BrandIdentity />
                            {signIn}
                            <LegalLinks />
                        </div>
                    </div>
                ) : null}
                {!showCover && (
                    <section
                        className="entry-account"
                        aria-labelledby="auth-heading"
                    >
                        {children ?? (
                            <div
                                id="auth-heading"
                                role="status"
                                aria-label="Opening feedfold"
                            >
                                <BrandIdentity decorative loading />
                            </div>
                        )}
                    </section>
                )}
            </div>
        </main>
    );
}
