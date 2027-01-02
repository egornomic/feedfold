function fragmentId(link: Element, article: URL | null) {
    const href = link.getAttribute("href") ?? "";
    const hash = href.indexOf("#");
    if (hash < 0) {
        return null;
    }
    if (hash > 0) {
        const url = URL.parse(href, article ?? undefined);
        // Feed URLs can carry campaign parameters absent from the article's links.
        if (
            !article ||
            !url ||
            url.origin !== article.origin ||
            url.pathname !== article.pathname ||
            (url.search && url.search !== article.search)
        ) {
            return null;
        }
    }
    try {
        return decodeURIComponent(href.slice(hash + 1));
    } catch {
        return null;
    }
}

function referenceMarker(link: HTMLAnchorElement) {
    const wrapper = link.closest("sup, span") ?? link;
    if (link.id || wrapper.id) {
        return link.id || wrapper.id;
    }
    const previous = wrapper.previousElementSibling;
    return previous?.matches(":empty") ? previous.id : null;
}

function isNoteReference(
    link: HTMLAnchorElement,
    target: HTMLElement | null,
    article: URL | null,
) {
    if (
        link.closest('sup, [role="doc-noteref"]') ||
        link.querySelector("sup") ||
        link.relList.contains("footnote") ||
        target?.matches('[role="doc-endnote"], [role="doc-footnote"]')
    ) {
        return true;
    }
    // Plain markers can point directly at an identical number that links back.
    const label = link.textContent.trim();
    return (
        target?.matches("a[href]") &&
        /^\d+$/.test(label) &&
        target.textContent.trim() === label &&
        fragmentId(target, article) === link.id
    );
}

function tooltipNote(title: string, list: HTMLOListElement) {
    // Some feeds only supply a formatted tooltip. Insert it into the source
    // before sanitization so its links and markup get the same rules as prose.
    const note = list.ownerDocument.createElement("li");
    note.innerHTML = title;
    list.append(note);
    return note;
}

// If a feed omits anchor IDs, use an unambiguous numbered list with a return arrow.
function numberedNote(root: ParentNode, label: string) {
    if (!/^[1-9]\d*$/.test(label)) {
        return null;
    }
    const matches = [...root.querySelectorAll("ol:not([start])")]
        .map((list) => list.children.item(Number(label) - 1))
        .filter(
            (item): item is HTMLLIElement =>
                item?.matches("li:not([id])") === true &&
                item.querySelector('a[href^="#"]')?.textContent.trim() === "↩",
        );
    return matches.length === 1 ? matches[0] : null;
}

function markBacklinks(
    note: HTMLElement,
    link: HTMLAnchorElement,
    article: URL | null,
) {
    const marker = referenceMarker(link);
    for (const back of note.querySelectorAll('a[href*="#"]')) {
        const destination = fragmentId(back, article);
        if (
            destination &&
            (marker ? destination === marker : back.textContent.trim() === "↩")
        ) {
            back.setAttribute("data-reader-note-back", "");
        }
    }
}

// Resolve publisher IDs before sanitization. Only inert, article-local keys
// reach the reader, even when several articles use the same fragment names.
export function markFootnotes(
    root: Document | DocumentFragment,
    baseUrl?: string,
) {
    const article = baseUrl ? URL.parse(baseUrl) : null;
    const container = "body" in root ? root.body : root;
    const endnotes = container.ownerDocument.createElement("ol");
    const notes = new Map<string, HTMLElement>();
    for (const link of container.querySelectorAll<HTMLAnchorElement>(
        'a[href*="#"]',
    )) {
        const id = fragmentId(link, article);
        if (!id || link.hasAttribute("data-reader-note-back")) {
            continue;
        }
        const target = root.getElementById(id);
        if (!isNoteReference(link, target, article)) {
            continue;
        }
        let note =
            notes.get(id) ??
            target?.closest<HTMLElement>(
                'li, dd, aside, div, p, [role="doc-footnote"], [role="doc-endnote"]',
            );
        if (!note && !target) {
            note = link.title.trim()
                ? tooltipNote(link.title, endnotes)
                : numberedNote(container, link.textContent.trim());
        }
        if (!note || note.contains(link)) {
            continue;
        }
        notes.set(id, note);
        note.dataset.readerNote = id;
        link.dataset.readerNoteRef = id;
        link.removeAttribute("title");
        markBacklinks(note, link, article);
    }
    if (endnotes.children.length) {
        container.append(endnotes);
    }
    return notes.size
        ? container.querySelectorAll<HTMLElement>("[data-reader-note]")
        : [];
}

// Readability can discard short, link-heavy endnotes while retaining their
// references. Save each group in source order before Readability mutates it.
export function articleSerializer(document: Document) {
    const groups = Map.groupBy(
        markFootnotes(document, document.URL),
        (note) => note.parentElement,
    );
    const originals = Array.from(groups.values(), (group) =>
        group.map((note) => note.cloneNode(true) as HTMLElement),
    );
    return (node: Node) => {
        const article = node as HTMLElement;
        if (!originals.length) {
            return article.innerHTML;
        }
        const referenced = new Set(
            Array.from(
                article.querySelectorAll<HTMLElement>("[data-reader-note-ref]"),
                (ref) => ref.dataset.readerNoteRef,
            ),
        );
        const retained = new Map(
            Array.from(
                article.querySelectorAll<HTMLElement>("[data-reader-note]"),
                (note) => [note.dataset.readerNote, note] as const,
            ),
        );
        for (const group of originals) {
            restoreEndnotes(article, group, referenced, retained);
        }
        return article.innerHTML;
    };
}

function restoreEndnotes(
    article: HTMLElement,
    group: HTMLElement[],
    referenced: Set<string | undefined>,
    retained: Map<string | undefined, HTMLElement>,
) {
    const missing: HTMLElement[] = [];
    let last: HTMLElement | undefined;
    for (const note of group) {
        const key = note.dataset.readerNote;
        const current = retained.get(key);
        if (current) {
            current.before(...missing.splice(0));
            last = current;
        } else if (referenced.has(key)) {
            missing.push(note);
        }
    }
    if (!missing.length) {
        return;
    }
    if (last) {
        last.after(...missing);
    } else if (missing[0]?.tagName === "LI") {
        const list = article.ownerDocument.createElement("ol");
        list.append(...missing);
        article.append(list);
    } else {
        article.append(...missing);
    }
}
