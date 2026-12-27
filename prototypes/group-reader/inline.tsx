import { type ComponentProps, use } from "react";
import { ArticleHeader as Header } from "../../src/client/features/reader/article/article-header";
import { CurrentGroup, GroupPosition, Skip, TitleList } from "./group";
import { Preview } from "./workspace";

export function ArticleHeader(props: ComponentProps<typeof Header>) {
    const group = use(CurrentGroup);
    const preview = use(Preview);
    if (
        !group ||
        preview?.design !== 1 ||
        group.story.articles[group.index]?.id !== props.article.id
    ) {
        return <Header {...props} />;
    }
    return (
        <div className="group-inline">
            <Header {...props} />
            <nav aria-label="Next in this group">
                <div className="group-toolbar">
                    <GroupPosition {...group} />
                    <Skip {...group} />
                </div>
                <TitleList {...group} remaining />
            </nav>
        </div>
    );
}
