import { Menu } from "lucide-react";
import {
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
    useLayoutEffect,
    useState,
} from "react";
import { useInterfaceState } from "../session/provider";

export function PageHeader({
    title,
    description,
    actions,
}: {
    title: string;
    description?: string;
    actions?: ReactNode;
}) {
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    return (
        <header className="page-header">
            <button
                className="icon-button menu-button"
                type="button"
                onClick={() => setNavOpen(true)}
                aria-label="Open navigation"
            >
                <Menu aria-hidden="true" size={19} />
            </button>
            <div className="page-header-copy">
                <h1>{title}</h1>
                {description ? <p>{description}</p> : null}
            </div>
            {actions ? (
                <div className="page-header-actions">{actions}</div>
            ) : null}
        </header>
    );
}

export function useTabbedPage(selectedTabId: string) {
    const [page, pageRef] = useState<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        const tab = page?.querySelector(`#${selectedTabId}`);
        if (!page || !tab?.parentElement) {
            return;
        }
        page.scrollTop = 0;
        const revealTab = () =>
            tab.scrollIntoView({ block: "nearest", inline: "nearest" });
        const observer = new ResizeObserver(revealTab);
        observer.observe(tab.parentElement);
        observer.observe(tab);
        return () => observer.disconnect();
    }, [page, selectedTabId]);
    return { page, pageRef };
}

export function handleTabListKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        return;
    }

    const tabs = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const currentIndex = tabs.indexOf(
        document.activeElement as HTMLButtonElement,
    );
    const nextIndex =
        event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : event.key === "ArrowRight"
                ? (Math.max(currentIndex, 0) + 1) % tabs.length
                : (currentIndex <= 0 ? tabs.length : currentIndex) - 1;

    event.preventDefault();
    tabs[nextIndex]?.focus();
    tabs[nextIndex]?.click();
}
