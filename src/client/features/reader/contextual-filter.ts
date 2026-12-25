import type { Article } from "../../../shared/types.js";

export interface ContextArticleReturn {
    article: Article;
    index: number;
}

export function articlesWithContextReturn(
    articles: Article[],
    returnTarget: ContextArticleReturn | null,
): Article[] {
    if (!returnTarget) {
        return articles;
    }
    const { article, index } = returnTarget;
    const position = articles.findIndex((row) => row.id === article.id);
    const current = articles[position];
    if (!current) {
        return articles.toSpliced(index, 0, article);
    }
    if (current.contentRevision > article.contentRevision) {
        return articles;
    }
    return articles.with(position, {
        ...article,
        isRead: current.isRead,
        isSaved: current.isSaved,
    });
}
