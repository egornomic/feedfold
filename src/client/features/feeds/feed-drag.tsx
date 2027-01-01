import { pointerIntersection } from "@dnd-kit/collision";
import {
    Accessibility,
    Feedback,
    KeyboardSensor,
    PointerActivationConstraints,
    PointerSensor,
} from "@dnd-kit/dom";
import {
    DragDropProvider,
    useDraggable,
    useDragOperation,
    useDroppable,
} from "@dnd-kit/react";
import {
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
} from "react";
import { toast } from "sonner";
import type { Feed } from "../../../shared/types";
import { errorMessage } from "../../api/api-contract";
import type { MoveFeed } from "./move-feed";

export type FeedDropTarget = number | "top-level";

export interface FeedDragState {
    draggedFeed: Feed | null;
    movingFeedId: number | null;
}

interface FeedFocusTarget {
    feedId: number;
    folderId: number | null;
}

type FeedDragPhase =
    | { phase: "idle"; focusAfterMove: FeedFocusTarget | null }
    | { phase: "dragging"; feed: Feed }
    | { phase: "moving"; feed: Feed };

const IDLE: FeedDragPhase = { phase: "idle", focusAfterMove: null };

const FeedDragContext = createContext<
    FeedDragState & {
        focusAfterMove: FeedFocusTarget | null;
        clearFocusAfterMove: () => void;
    }
>({
    draggedFeed: null,
    movingFeedId: null,
    focusAfterMove: null,
    clearFocusAfterMove: () => {},
});
const sensors = [
    PointerSensor.configure({
        activationConstraints: (event) =>
            event.pointerType === "touch"
                ? [
                      new PointerActivationConstraints.Delay({
                          value: 250,
                          tolerance: 5,
                      }),
                  ]
                : [new PointerActivationConstraints.Distance({ value: 5 })],
    }),
    KeyboardSensor.configure({
        offset: 20,
        keyboardCodes: {
            ...KeyboardSensor.defaults.keyboardCodes,
            start: ["Space"],
        },
    }),
];

const accessibility: NonNullable<
    ConstructorParameters<typeof Accessibility>[1]
> = {
    announcements: {
        dragstart: ({ operation: { source } }) =>
            `Picked up ${source?.data.feed.title}.`,
        dragover: ({ operation: { target } }) =>
            target
                ? `Move to ${target.data.label}.`
                : "Choose a folder or the top level.",
        dragend: ({ operation: { source, target }, canceled }) =>
            canceled || !target
                ? "Move canceled."
                : `Move requested for ${source?.data.feed.title} to ${target.data.label}.`,
    },
};

export function feedDropTarget(folderId: number | null): FeedDropTarget {
    return folderId ?? "top-level";
}

export function FeedDragProvider({
    children,
    onMoveFeed,
}: {
    children: ReactNode;
    onMoveFeed: MoveFeed;
}) {
    const [drag, setDrag] = useState<FeedDragPhase>(IDLE);
    const clearFocusAfterMove = useCallback(
        () => setDrag((current) => (current.phase === "idle" ? IDLE : current)),
        [],
    );
    const draggedFeed = drag.phase === "dragging" ? drag.feed : null;
    const movingFeedId = drag.phase === "moving" ? drag.feed.id : null;
    const focusAfterMove = drag.phase === "idle" ? drag.focusAfterMove : null;

    const dragState = useMemo(
        () => ({
            draggedFeed,
            movingFeedId,
            focusAfterMove,
            clearFocusAfterMove,
        }),
        [draggedFeed, movingFeedId, focusAfterMove, clearFocusAfterMove],
    );

    return (
        <DragDropProvider
            sensors={sensors}
            plugins={(defaults) => [
                ...defaults,
                Accessibility.configure(accessibility),
                Feedback.configure({ feedback: "clone", dropAnimation: null }),
            ]}
            onDragStart={({ operation }) => {
                const feed: Feed | undefined = operation.source?.data.feed;
                setDrag(feed ? { phase: "dragging", feed } : IDLE);
            }}
            onDragEnd={async ({ operation, canceled }) => {
                const feed: Feed | undefined = operation.source?.data.feed;
                const destination = operation.target?.data;
                if (
                    canceled ||
                    !feed ||
                    !destination ||
                    feed.folderId === destination.folderId
                ) {
                    setDrag(IDLE);
                    return;
                }
                setDrag({ phase: "moving", feed });
                let focusAfterMove: FeedFocusTarget | null = null;
                try {
                    await onMoveFeed(feed, destination.folderId);
                    destination.onMoved?.();
                    if (operation.activatorEvent instanceof KeyboardEvent) {
                        focusAfterMove = {
                            feedId: feed.id,
                            folderId: destination.folderId,
                        };
                    }
                } catch (error) {
                    toast.error(errorMessage(error));
                } finally {
                    setDrag({ phase: "idle", focusAfterMove });
                }
            }}
        >
            <FeedDragContext value={dragState}>{children}</FeedDragContext>
        </DragDropProvider>
    );
}

export function useFeedDrag(): FeedDragState {
    return useContext(FeedDragContext);
}

export function useFeedDraggable(feed: Feed) {
    const { movingFeedId, focusAfterMove, clearFocusAfterMove } =
        useContext(FeedDragContext);
    const { source } = useDragOperation();
    const result = useDraggable({
        id: `feed:${feed.id}`,
        data: { feed },
        disabled: movingFeedId !== null,
    });
    useEffect(() => {
        // Query notifications can render the destination after the move promise resolves.
        // Wait for that row and for removal of the drag preview before restoring focus.
        if (
            source ||
            focusAfterMove?.feedId !== feed.id ||
            focusAfterMove.folderId !== feed.folderId
        ) {
            return;
        }
        const element = result.draggable.element;
        if (element instanceof HTMLElement) {
            element.focus();
            clearFocusAfterMove();
        }
    }, [
        source,
        focusAfterMove,
        feed.id,
        feed.folderId,
        result.draggable,
        clearFocusAfterMove,
    ]);
    return result;
}

export function useFeedDropTarget(
    folderId: number | null,
    label: string,
    onMoved?: () => void,
) {
    const { draggedFeed, movingFeedId } = useFeedDrag();
    const available = draggedFeed !== null && draggedFeed.folderId !== folderId;
    const droppable = useDroppable({
        id: feedDropTarget(folderId),
        data: { folderId, label, onMoved },
        disabled: movingFeedId !== null,
        accept: (source) => source.data.feed.folderId !== folderId,
        collisionDetector: pointerIntersection,
    });
    return { ...droppable, available };
}
