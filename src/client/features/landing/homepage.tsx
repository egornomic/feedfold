import { useQuery } from "@tanstack/react-query";
import { ArrowRight, LoaderCircle } from "lucide-react";
import {
    type ReactNode,
    useCallback,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { BrandIdentity } from "../../ui/brand";
import { LegalLinks } from "../../ui/legal-links";
import { screenQuery, useDelayedPending } from "../../ui/loading";
import { interactionMotionIsInstant } from "../../ui/motion";
import { EntryMotion, useEntryMotionState } from "./entry-motion";
import { type Geometry, observeLayout } from "./rain/drawing";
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
    const motion = useEntryMotionState();
    const [layout, setLayout] = useState<Geometry>();
    const page = useCallback(
        (element: HTMLDivElement) => observeLayout(element, setLayout),
        [],
    );
    const edition = useQuery(
        screenQuery("rain-edition", () => import("./rain/rain-edition")),
    );
    const Cover = edition.data?.default;
    const showProgress = useDelayedPending(pending, "login");
    const Icon = showProgress ? LoaderCircle : ArrowRight;
    const signInRef = useRef<HTMLButtonElement>(null);
    const account = useRef<HTMLElement>(null);
    const showCover = stage === "cover";
    useLayoutEffect(() => {
        if (account.current) {
            account.current.scrollTop = 0;
        }
        if (stage === "cover" && interactionMotionIsInstant()) {
            signInRef.current?.focus();
        }
    }, [stage]);

    useLayoutEffect(() => {
        const section = account.current;
        if (!children || !layout || !section) {
            return;
        }
        const panel = section.firstElementChild as HTMLElement;
        const { rx, ry, rw, rh } = layout;
        const observer = new ResizeObserver(() => {
            const right =
                section.offsetLeft + panel.offsetLeft + panel.offsetWidth;
            const bottom = section.offsetTop + panel.offsetHeight;
            // The form approaches from the upper left. Check the bun, hair
            // and newspaper in image coordinates, skipping transparent space.
            const x = (right - rx) / rw;
            const y = (bottom - ry) / rh;
            section.toggleAttribute(
                "data-overlaps-reader",
                (x > 0.45 && y > 0.02) ||
                    (x > 0.35 && y > 0.08) ||
                    (x > 0.15 && y > 0.18),
            );
        });
        observer.observe(panel);
        return () => observer.disconnect();
    }, [children, layout]);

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
                className={showProgress ? "spin" : undefined}
                size={showProgress ? 18 : 20}
                aria-hidden="true"
            />
        </button>
    );
    return (
        <EntryMotion value={motion}>
            <main className="entry" data-paused={motion.paused}>
                <div className="entry-page" ref={page} data-stage={stage}>
                    {Cover && layout ? (
                        <Cover
                            layout={layout}
                            blocked={!showCover}
                            pending={pending}
                        >
                            {signIn}
                        </Cover>
                    ) : showCover && edition.isError ? (
                        <div className="startup-page">
                            <div className="form-stack">
                                <BrandIdentity />
                                {signIn}
                                <LegalLinks />
                            </div>
                        </div>
                    ) : null}
                    {(!showCover || edition.isPending) && (
                        <section
                            ref={account}
                            className="entry-account"
                            aria-labelledby="auth-heading"
                        >
                            {children ?? (
                                <div
                                    id="auth-heading"
                                    className="account-topbar"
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
        </EntryMotion>
    );
}
