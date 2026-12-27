import { use } from "react";
import { ReaderPane as SingleArticle } from "../../src/client/features/reader/views/reader-pane";
import { CurrentGroup, type PaneProps } from "./group";
import { Outline } from "./outline";
import { Stream } from "./stream";
import { Preview } from "./workspace";

export function ReaderPane(props: PaneProps) {
    const preview = use(Preview);
    const { article, story } = props.view;
    if (!preview || !story) {
        return <SingleArticle {...props} />;
    }
    const group = {
        story,
        index: story.articles.findIndex((row) => row.id === article.id),
        skip: props.onSkipGroup,
        next: props.onNext,
        last: !props.nextArticle && !preview.hasMore,
    };
    const view = { ...props.view, story: undefined };
    const single = <SingleArticle {...props} view={view} />;
    return (
        <CurrentGroup key={preview.replay} value={group}>
            {preview.design === 0 ? (
                <Outline group={group}>{single}</Outline>
            ) : preview.design === 1 ? (
                single
            ) : (
                <Stream
                    key={story.articles[0]?.id}
                    group={group}
                    {...props}
                    view={view}
                />
            )}
        </CurrentGroup>
    );
}
