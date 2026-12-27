import { type ReactNode, useRef } from "react";
import { type Group, GroupIndex } from "./group";

export function Outline({
    group,
    children,
}: {
    group: Group;
    children: ReactNode;
}) {
    const root = useRef<HTMLDivElement>(null);
    return (
        <div className="group-outline" ref={root}>
            {children}
            <GroupIndex
                group={group}
                onCurrent={() =>
                    root.current
                        ?.querySelector(".article-swipe-layer.is-active")
                        ?.scrollTo(0, 0)
                }
            />
        </div>
    );
}
