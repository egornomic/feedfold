import {
    type ComponentProps,
    createContext,
    useEffect,
    useLayoutEffect,
    useState,
} from "react";
import { ReaderWorkspace as Workspace } from "../../src/client/features/reader/reader-workspace";
import { initialDesign, Picker } from "./picker";
import "./reader.css";

type Props = ComponentProps<typeof Workspace>;
export const Preview = createContext<{
    design: number;
    replay: number;
    open: Props["articleActions"]["openArticle"];
    hasMore: boolean;
} | null>(null);

// Enter through Unread, just as a reader opening an item in the queue would.
// A regular deep link opens one subscription and has no group context.
let start = Number(location.pathname.match(/^\/articles\/(\d+)$/)?.[1]);
if (start) {
    history.replaceState(null, "", "/articles/unread");
}

export function ReaderWorkspace(props: Props) {
    const [{ design, replay }, setDesign] = useState({
        design: initialDesign,
        replay: 0,
    });
    const { queue, articleActions, readerOpen } = props;
    const open = articleActions.openArticle;
    useLayoutEffect(() => {
        const article = start && queue.articles.find((row) => row.id === start);
        if (article) {
            start = 0;
            open(article);
        }
    }, [queue.articles, open]);

    // Let rapid J/K navigation settle before adding the picker to the URL.
    // WebKit limits how often a page can replace its history entry.
    const activeId = props.route.routedArticleId;
    useEffect(() => {
        if (activeId === null) {
            return;
        }
        const timer = window.setTimeout(() => {
            const url = new URL(location.href);
            url.searchParams.set("v", String(design + 1));
            if (
                url.pathname === `/articles/${activeId}` &&
                url.href !== location.href
            ) {
                history.replaceState(history.state, "", url);
            }
        }, 140);
        return () => window.clearTimeout(timer);
    }, [activeId, design]);

    return (
        <Preview
            value={{ design, replay, open, hasMore: queue.nextCursor !== null }}
        >
            <Workspace {...props} />
            {readerOpen && (
                <Picker
                    current={design}
                    select={(index) =>
                        setDesign({ design: index, replay: replay + 1 })
                    }
                />
            )}
        </Preview>
    );
}
