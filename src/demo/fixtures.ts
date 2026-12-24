import { youtubeMediaFromUrl } from "../server/article-media.js";
import { assert } from "../shared/assert.js";
import {
    type AiSettings,
    type AppSettings,
    type Article,
    DEFAULT_ARTICLE_ORDERING,
    type Feed,
    type Folder,
    type Rule,
} from "../shared/types.js";

export interface DemoData {
    articles: Article[];
    feeds: Feed[];
    folders: Folder[];
    rules: Rule[];
    settings: AppSettings;
    aiSettings: AiSettings;
    samples: Map<
        number,
        { digest: string; french: string; fullFrench: string | undefined }
    >;
}

export const DEMO_RELEASE_ARTICLE_ID = 17;

interface DemoArticleBase {
    id: number;
    feedId: number;
    title: string;
    author?: string;
    summary: string;
    html: string;
    french: string;
    full?: { html: string; french: string };
    digest: string;
    url?: string;
    imageUrl?: string;
    isRead?: boolean;
    isSaved?: boolean;
}

type DemoArticleSpec = DemoArticleBase &
    (
        | { hoursAgo: number; publishedAt?: never }
        | { hoursAgo?: never; publishedAt: string }
    );

interface DemoFeedSource {
    feedUrl: string;
    siteUrl: string;
}

interface DemoFeedOptions {
    folderId?: number;
    source?: DemoFeedSource;
}

const releaseFeed = "https://github.com/egornomic/feedfold/releases.atom";

// Snapshot of the GitHub Atom entry. Only the release page lists the files.
const releaseNotes = `<h2>New in 1.2.0</h2>
<p>Choose <strong>Article order</strong> in a feed’s settings to read the oldest or newest articles first. For example, you can follow a tutorial series from the beginning while keeping the rest of the folder newest first. Choose <strong>Use folder order</strong> to switch back.</p>
<h2>Fixes</h2>
<ul>
<li>You can now page through large libraries without the reader stopping after the first few pages.</li>
<li>The web and desktop readers now show articles in the same order when publication dates are missing or identical.</li>
<li>Rules now match the same visible article text as search. A phrase split by a link will match, and hidden HTML such as <code>href</code> will no longer trigger a rule.</li>
</ul>
<h2>Upgrading</h2>
<p>Feedfold updates the database and recalculates rule matches without marking existing articles as read.</p>
<p><strong>If you self-host</strong>, back up your database before upgrading. The supplied <a href="https://github.com/egornomic/feedfold/blob/v1.2.0/compose.yaml" target="_blank" rel="noopener noreferrer">Compose file</a> now uses feedfold.com settings, including open registration. Review the public URL, registration policy, account limit and YouTube credentials before you start the server. Build or supply the image separately. Compose no longer builds it for you.</p>
<h2>macOS downloads</h2>
<p>Download the DMG or ZIP for Apple silicon below. Both use an ad-hoc signature.</p>
<p><a href="https://github.com/egornomic/feedfold/compare/v1.1.0...v1.2.0" target="_blank" rel="noopener noreferrer">Full list of changes</a></p>`;

const releaseNotesFrench = `<h2>Nouveautés de la version 1.2.0</h2>
<p>Dans les paramètres d’un flux, choisissez <strong>Article order</strong> pour lire les articles du plus ancien au plus récent ou inversement. Vous pouvez, par exemple, suivre un tutoriel depuis le début tout en gardant les articles les plus récents en tête du reste du dossier. Choisissez <strong>Use folder order</strong> pour rétablir l’ordre du dossier.</p>
<h2>Correctifs</h2>
<ul>
<li>Vous pouvez désormais parcourir de grandes bibliothèques sans que le lecteur ne s’arrête après quelques pages.</li>
<li>Les lecteurs web et de bureau affichent les articles dans le même ordre lorsque les dates de publication sont absentes ou identiques.</li>
<li>Les règles portent désormais sur le même texte visible que la recherche. Elles reconnaissent les expressions coupées par un lien et ignorent le code HTML invisible, comme <code>href</code>.</li>
</ul>
<h2>Mise à niveau</h2>
<p>Feedfold met à jour la base de données et recalcule les correspondances des règles sans marquer les articles existants comme lus.</p>
<p><strong>Si vous hébergez feedfold vous-même</strong>, sauvegardez votre base de données avant la mise à niveau. Le <a href="https://github.com/egornomic/feedfold/blob/v1.2.0/compose.yaml" target="_blank" rel="noopener noreferrer">fichier Compose</a> fourni reprend désormais les paramètres de feedfold.com, y compris les inscriptions ouvertes. Vérifiez l’URL publique, la politique d’inscription, la limite de comptes et les identifiants YouTube avant de démarrer le serveur. Construisez ou fournissez l’image séparément. Compose ne la construit plus pour vous.</p>
<h2>Téléchargements pour macOS</h2>
<p>Téléchargez le DMG ou le ZIP pour Apple silicon ci-dessous. Les deux utilisent une signature ad hoc.</p>
<p><a href="https://github.com/egornomic/feedfold/compare/v1.1.0...v1.2.0" target="_blank" rel="noopener noreferrer">Liste complète des changements</a></p>`;

const releaseAssets = `<ul>
<li><a href="https://github.com/egornomic/feedfold/releases/download/v1.2.0/feedfold-1.2.0-arm64-mac.zip" target="_blank" rel="noopener noreferrer">feedfold-1.2.0-arm64-mac.zip</a></li>
<li><a href="https://github.com/egornomic/feedfold/releases/download/v1.2.0/feedfold-1.2.0-arm64.dmg" target="_blank" rel="noopener noreferrer">feedfold-1.2.0-arm64.dmg</a></li>
<li><a href="https://github.com/egornomic/feedfold/releases/download/v1.2.0/SHA256SUMS" target="_blank" rel="noopener noreferrer">SHA256SUMS</a></li>
</ul>`;

function specimen(text: string, paper: string, ink: string): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240">
        <rect width="360" height="240" fill="${paper}"/>
        <text x="180" y="165" text-anchor="middle" fill="${ink}" font-family="Georgia, serif" font-size="144">${text}</text>
    </svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function quiz(items: [string, string, string][]): string {
    const questions = items.map(
        ([topic, question], i) =>
            `<h3>${topic}</h3><p>${question}<sup><a href="#note-${i}" data-reader-note-ref="${i}">${i + 1}</a></sup></p>`,
    );
    const answers = items.map(
        ([, , answer], i) => `<li data-reader-note="${i}">${answer}</li>`,
    );
    return `${questions.join("")}<hr><ol>${answers.join("")}</ol>`;
}

function table(headings: string[], rows: string[][]): string {
    const header = headings
        .map((cell) => `<th scope="col">${cell}</th>`)
        .join("");
    const body = rows
        .map(
            (row) =>
                `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`,
        )
        .join("");
    return `<div class="article-table-scroll" tabindex="0" role="region" aria-label="Scrollable table"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function powerTable(
    headings: string[],
    router: string,
    server: string,
): string {
    return table(headings, [
        [server, "5 W", "24", "120 Wh", "840 Wh"],
        [router, "2.5 W", "24", "60 Wh", "420 Wh"],
        [
            "<strong>Total</strong>",
            "7.5 W",
            "24",
            "<strong>180 Wh</strong>",
            "<strong>1 260 Wh</strong>",
        ],
    ]);
}

function quotation(text: string): string {
    return (
        '<figure class="article-quote"><blockquote class="article-prose-quote-marked"><span class="article-quote-mark" aria-hidden="true">“</span>' +
        `<p>${text}</p></blockquote>` +
        '<figcaption>— Blaise Pascal, <a href="https://fr.wikisource.org/wiki/Les_Provinciales_(Vall%C3%A9e)/16" target="_blank" rel="noreferrer"><cite>Les Provinciales</cite>, XVI</a></figcaption></figure>'
    );
}

function code(text: string): string {
    return `<pre><code>${text}</code></pre>`;
}

const logs = code(
    "01:59:58 -0600  GET /feed.xml\n01:00:03 -0700  GET /feed.xml",
);
const equation = String.raw`\[
  r = \frac{2}{r}
  \quad\Longrightarrow\quad
  r = \sqrt{2}
\]`;
const languages =
    '<p lang="en" dir="ltr">Good morning, reader.</p>' +
    '<p lang="ar" dir="rtl">صباح الخير أيها القارئ.</p>' +
    '<p lang="he" dir="rtl">בוקר טוב, קורא יקר.</p>' +
    '<p lang="ja" dir="ltr">読者の皆さん、おはようございます。</p>';

function before(now: Date, hours: number): string {
    return new Date(now.getTime() - hours * 60 * 60 * 1_000).toISOString();
}

function createFeed(
    id: number,
    title: string,
    createdAt: string,
    options: DemoFeedOptions = {},
): Feed {
    const feedSlug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    return {
        id,
        folderId: options.folderId ?? null,
        sortDirection: null,
        deliveryError: null,
        title,
        feedUrl:
            options.source?.feedUrl ??
            `https://example.com/${feedSlug}/feed.xml`,
        siteUrl: options.source?.siteUrl ?? `https://example.com/${feedSlug}`,
        sourceKind: id === 6 ? "web" : "published",
        lastErrorKind: null,
        lastMatchCount: id === 6 ? 18 : null,
        createdAt,
        pollIntervalMinutes: 30,
        unreadCount: 0,
        totalCount: 0,
        paused: false,
        refreshing: false,
        lastPostAt: null,
        lastAttemptAt: createdAt,
        lastSuccessAt: createdAt,
        lastHttpStatus: 200,
        lastError: null,
        nextPollAt: null,
    };
}

export function createDemoData(
    now = new Date(),
    imageUrl: (file: URL) => string = (file) => file.href,
): DemoData {
    const nearInfrared = imageUrl(
        new URL("./southern-ring-nircam.webp", import.meta.url),
    );
    const midInfrared = imageUrl(
        new URL("./southern-ring-miri.webp", import.meta.url),
    );
    function gallery(near: string, mid: string): string {
        return (
            `<figure><img src="${nearInfrared}" width="1280" height="1192" alt="Webb · NIRCam — ${near}"><figcaption>${near}</figcaption></figure>` +
            `<figure><img src="${midInfrared}" width="1280" height="1110" alt="Webb · MIRI — ${mid}"><figcaption>${mid}</figcaption></figure>` +
            '<p><small><a href="https://science.nasa.gov/asset/webb/southern-ring-nebula-nircam-and-miri-images-side-by-side/" target="_blank" rel="noreferrer">NASA, ESA, CSA, STScI</a></small></p>'
        );
    }

    const createdAt = before(now, 24 * 90);
    const folders: Folder[] = [
        {
            id: 5,
            parentId: null,
            name: "feedfold",
            position: 0,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
        {
            id: 1,
            parentId: null,
            name: "Reading",
            position: 1,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
        {
            id: 2,
            parentId: 1,
            name: "Type & math",
            position: 0,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
        {
            id: 3,
            parentId: null,
            name: "Newsletters",
            position: 2,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
        {
            id: 4,
            parentId: null,
            name: "Web & code",
            position: 3,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
    ];
    const feeds = [
        createFeed(8, "GitHub releases", createdAt, {
            folderId: 5,
            source: {
                feedUrl: releaseFeed,
                siteUrl: "https://github.com/egornomic/feedfold/releases",
            },
        }),
        createFeed(1, "Reader guide", createdAt, { folderId: 1 }),
        createFeed(2, "3Blue1Brown", createdAt, {
            source: {
                feedUrl:
                    "https://www.youtube.com/feeds/videos.xml?channel_id=UCYO_jab_esuFRV4b17AJtAw",
                siteUrl: "https://www.youtube.com/@3blue1brown",
            },
        }),
        createFeed(3, "Type samples", createdAt, { folderId: 2 }),
        createFeed(4, "Sample newsletter", createdAt, { folderId: 3 }),
        createFeed(5, "Code snippets", createdAt, { folderId: 4 }),
        createFeed(6, "Project log", createdAt, { folderId: 4 }),
        createFeed(7, "Recipe box", createdAt, { folderId: 3 }),
    ];
    const feedsById = new Map(feeds.map((feed) => [feed.id, feed]));
    const articleSpecs: DemoArticleSpec[] = [
        {
            id: DEMO_RELEASE_ARTICLE_ID,
            feedId: 8,
            title: "feedfold 1.2.0",
            url: "https://github.com/egornomic/feedfold/releases/tag/v1.2.0",
            author: "egornomic",
            publishedAt: "2026-12-12T14:39:51.000Z",
            summary:
                "Choose Article order in a feed’s settings to read the oldest or newest articles first.",
            html: releaseNotes,
            french: releaseNotesFrench,
            full: {
                html: `${releaseNotes}<h2>Assets</h2>${releaseAssets}`,
                french: `${releaseNotesFrench}<h2>Fichiers</h2>${releaseAssets}`,
            },
            digest: "Choose a reading order per feed. The update also fixes pagination and rule matching. If you self-host, check the Compose settings before upgrading.",
            isSaved: true,
        },
        {
            id: 1,
            feedId: 1,
            title: "Can you spot the second star?",
            hoursAgo: 1,
            summary: "Zoom in on two views of the Southern Ring Nebula.",
            imageUrl: nearInfrared,
            html:
                "<p>Open a photo. Pinch or press <kbd>+</kbd> to zoom in. On a keyboard, use <kbd>←</kbd> and <kbd>→</kbd> to switch photos.</p>" +
                gallery(
                    "Near infrared. One star outshines its neighbor.",
                    "Mid-infrared. Look just to the left of the bright star.",
                ),
            french:
                "<p>Ouvrez une photo. Écartez deux doigts ou appuyez sur <kbd>+</kbd> pour zoomer. Au clavier, utilisez <kbd>←</kbd> et <kbd>→</kbd> pour changer de photo.</p>" +
                gallery(
                    "Proche infrarouge. Une étoile éclipse sa voisine.",
                    "Infrarouge moyen. Regardez juste à gauche de l’étoile brillante.",
                ),
            digest: "Look just left of the bright star in Webb’s mid-infrared image. The second star shows up in red.",
        },
        {
            id: 2,
            feedId: 2,
            title: "The most unexpected answer to a counting puzzle",
            url: "https://www.youtube.com/watch?v=HEfHFsfGXjs",
            author: "3Blue1Brown",
            publishedAt: "2019-01-13T16:12:47.000Z",
            summary: "Solution: https://youtu.be/6dTyOl1fmDo",
            html: '<p>Solution: <a href="https://youtu.be/6dTyOl1fmDo" target="_blank" rel="noopener noreferrer">https://youtu.be/6dTyOl1fmDo</a></p>',
            french: '<p>Solution : <a href="https://youtu.be/6dTyOl1fmDo" target="_blank" rel="noopener noreferrer">https://youtu.be/6dTyOl1fmDo</a></p>',
            digest: "When one block weighs 10,000 times as much as the other, there are **314 collisions** — the first three digits of $$\\pi$$.",
        },
        {
            id: 3,
            feedId: 3,
            title: "The answers are in the footnotes",
            hoursAgo: 2,
            summary: "Which word gets shorter when you add two letters?",
            imageUrl: specimen("Q¹", "#f0d7b6", "#743b25"),
            html:
                "<p>Hover over a number or tap it to peek at the answer.</p>" +
                quiz([
                    [
                        "Sound",
                        "Which five-letter word sounds the same if you drop its last four letters?",
                        "Queue. The other four letters are waiting their turn.",
                    ],
                    [
                        "Meaning",
                        "Which word gets shorter when you add two letters?",
                        "Short. Add <em>er</em>.",
                    ],
                    [
                        "Spelling",
                        "Which word has three consecutive pairs of double letters?",
                        "B<mark>oo</mark><mark>kk</mark><mark>ee</mark>per.",
                    ],
                ]),
            french:
                "<p>Survolez un numéro ou touchez-le pour voir la réponse. Les devinettes portent sur des mots anglais.</p>" +
                quiz([
                    [
                        "Prononciation",
                        "Quel mot de cinq lettres se prononce comme sa première lettre ?",
                        "Queue. Les quatre autres lettres attendent leur tour.",
                    ],
                    [
                        "Sens",
                        "Quel mot devient plus court quand on lui ajoute deux lettres ?",
                        "Short. Ajoutez <em>er</em> pour obtenir <em>shorter</em>.",
                    ],
                    [
                        "Orthographe",
                        "Quel mot contient trois paires de lettres doubles consécutives ?",
                        "B<mark>oo</mark><mark>kk</mark><mark>ee</mark>per.",
                    ],
                ]),
            digest: "The three answers are **queue**, **short** and **bookkeeper**.",
        },
        {
            id: 4,
            feedId: 1,
            title: "One feed, three views",
            hoursAgo: 15,
            summary: "Press 1, 2 or 3 for Magazine, Grouped or Expanded view.",
            html: `${table(
                ["Key", "View", "What you see"],
                [
                    ["<kbd>1</kbd>", "Magazine", "Pictures and excerpts"],
                    ["<kbd>2</kbd>", "Grouped", "Headlines by feed"],
                    ["<kbd>3</kbd>", "Expanded", "Full posts in one scroll"],
                ],
            )}<p>Open the feedfold release and press <kbd>W</kbd> to see the downloads. Press <kbd>?</kbd> for all shortcuts.</p>`,
            french:
                table(
                    ["Touche", "Vue", "Affichage"],
                    [
                        ["<kbd>1</kbd>", "Magazine", "Images et extraits"],
                        ["<kbd>2</kbd>", "Grouped", "Titres par flux"],
                        ["<kbd>3</kbd>", "Expanded", "Articles à la suite"],
                    ],
                ) +
                "<p>Ouvrez les notes de version de feedfold et appuyez sur <kbd>W</kbd> pour voir les téléchargements. Appuyez sur <kbd>?</kbd> pour voir tous les raccourcis.</p>",
            digest: "Press **1** for previews, **2** for headlines grouped by feed or **3** to read posts one after another.",
        },
        {
            id: 5,
            feedId: 2,
            title: "Why colliding blocks compute pi",
            url: "https://www.youtube.com/watch?v=6dTyOl1fmDo",
            author: "3Blue1Brown",
            publishedAt: "2025-03-13T15:36:52.000Z",
            summary:
                "The physics behind one of the most surprising occurrences of pi",
            html: "<p>The physics behind one of the most surprising occurrences of pi</p>",
            french: "<p>La physique derrière l’une des apparitions les plus surprenantes de pi</p>",
            digest: "Plot the blocks’ velocities on two axes, scaled by the square roots of their masses. Conservation of energy puts every point on a circle. Counting collisions becomes a question about angles.",
        },
        {
            id: 6,
            feedId: 4,
            title: "The missing sponsor paragraph",
            hoursAgo: 4,
            summary: "Choose “Show original” to see what the rule caught.",
            imageUrl: specimen("¶", "#c5dace", "#205344"),
            html:
                "<p>This rule hides one paragraph. The rest of the newsletter stays in place.</p>" +
                "<p>This issue is brought to you by <em>[sponsor name]</em>.</p>" +
                "<p>Open <strong>Rules → Hide sponsor paragraphs</strong> to see the phrase that matched.</p>",
            french:
                "<p>Cette règle masque un seul paragraphe. Le reste de la lettre reste en place.</p>" +
                "<p>Ce numéro vous est offert par <em>[nom du sponsor]</em>.</p>" +
                "<p>Ouvrez <strong>Rules → Hide sponsor paragraphs</strong> pour voir les mots qui ont déclenché le filtre.</p>",
            digest: "A rule folds the sponsor paragraph. **Show original** reveals it for this article.",
        },
        {
            id: 7,
            feedId: 6,
            title: "Follow a page without RSS",
            hoursAgo: 40,
            summary:
                "Turn a list of updates into a feed. Each new link becomes a post.",
            html:
                "<p>This post comes from a sample web feed. In your own account, try a public page with a list of updates.</p>" +
                "<ol><li>Choose <strong>Add feed</strong> and paste the page address.</li><li>If there’s no published feed, choose <strong>Set up web feed</strong>.</li><li>Select the list you want and check the preview.</li><li>Choose <strong>Add web feed</strong>.</li></ol>",
            french:
                "<p>Cet article provient d’un exemple de flux web. Dans votre compte, essayez une page publique qui liste des nouveautés.</p>" +
                "<ol><li>Choisissez <strong>Add feed</strong> et collez l’adresse.</li><li>Si le site ne publie aucun flux, choisissez <strong>Set up web feed</strong>.</li><li>Sélectionnez la liste et vérifiez l’aperçu.</li><li>Choisissez <strong>Add web feed</strong>.</li></ol>",
            digest: "On a public page with no feed, select the list of updates. Each new link becomes an article.",
        },
        {
            id: 8,
            feedId: 7,
            imageUrl: specimen("½", "#cedeeb", "#264759"),
            title: "A recipe in two languages",
            hoursAgo: 52,
            summary: "Press T for French. The steps stay numbered.",
            html:
                "<h2>Lemon dressing</h2><p><em>For two</em></p><ul><li>1 tbsp lemon juice</li><li>1 tsp Dijon mustard</li><li>3 tbsp olive oil</li></ul>" +
                "<h3>In a jar</h3><ol><li>Stir the lemon juice into the mustard.</li><li>Add the oil, close the lid and shake.</li><li>Taste it on a leaf of lettuce.</li></ol>",
            french:
                "<h2>Vinaigrette au citron</h2><p><em>Pour deux personnes</em></p><ul><li>1 c. à soupe de jus de citron</li><li>1 c. à café de moutarde de Dijon</li><li>3 c. à soupe d’huile d’olive</li></ul>" +
                "<h3>Dans un bocal</h3><ol><li>Mélangez le jus de citron et la moutarde.</li><li>Ajoutez l’huile, fermez le bocal et secouez.</li><li>Goûtez sur une feuille de laitue.</li></ol>",
            digest: "Shake **3 parts olive oil** with **1 part lemon juice** and a little Dijon mustard.",
        },
        {
            id: 9,
            feedId: 3,
            title: "The square root in a sheet of A4",
            hoursAgo: 66,
            summary: "Compare the equation with the LaTeX you can copy.",
            imageUrl: specimen("√2", "#d0d6ed", "#353268"),
            html:
                "<p>Fold A4 in half to get A5. Turn the smaller sheet sideways and the proportions are the same, give or take a millimeter.</p>" +
                "<p>Let \\(r\\) be the long side divided by the short side. After the fold, the new ratio is \\(2/r\\).</p>" +
                equation +
                "<p>Copy the LaTeX</p>" +
                code(equation),
            french:
                "<p>Pliez une feuille A4 en deux pour obtenir du A5. Tournez la petite feuille et vous retrouvez les mêmes proportions, à un millimètre près.</p>" +
                "<p>Soit \\(r\\) le rapport du grand côté au petit. Après le pliage, ce rapport vaut \\(2/r\\).</p>" +
                equation +
                "<p>Copiez le code LaTeX</p>" +
                code(equation),
            digest: "The aspect ratio stays the same when $$r = 2/r$$. The positive solution is $$\\sqrt{2}$$.",
        },
        {
            id: 10,
            feedId: 6,
            imageUrl: specimen("Wh", "#f0d7b6", "#743b25"),
            title: "A solar-powered server, by the numbers",
            hoursAgo: 82,
            summary:
                "Scroll the table sideways to see the weekly totals on a phone.",
            html:
                "<p>Sample budget for a server and router running around the clock.</p>" +
                powerTable(
                    [
                        "Device",
                        "Power",
                        "Hours per day",
                        "Daily use",
                        "Weekly use",
                    ],
                    "Router",
                    "Server",
                ) +
                "<p>With four hours of peak sun, that’s \\(180/4 = 45\\) watts of panel output before losses.</p>",
            french:
                "<p>Estimation pour un serveur et un routeur allumés en permanence.</p>" +
                powerTable(
                    [
                        "Appareil",
                        "Puissance",
                        "Heures par jour",
                        "Par jour",
                        "Par semaine",
                    ],
                    "Routeur",
                    "Serveur",
                ) +
                "<p>Avec quatre heures de plein soleil, il faut une puissance de \\(180/4 = 45\\) watts avant les pertes.</p>",
            digest: "The server uses 120 Wh a day and the router uses 60 Wh. Together they need **180 Wh per day**, before losses.",
        },
        {
            id: 11,
            feedId: 5,
            title: "Follow GitHub releases with Atom",
            hoursAgo: 12,
            summary: "Copy the URL straight from the code block.",
            imageUrl: specimen("{ }", "#edd8d6", "#872e46"),
            html:
                "<p>Append <code>/releases.atom</code> to a public GitHub repository’s address. Here’s the feed for this app.</p>" +
                code(releaseFeed) +
                "<p>Copy the line into <strong>Add feed</strong>. To follow a different project, replace <code>egornomic/feedfold</code> with its owner and name.</p>",
            french:
                "<p>Ajoutez <code>/releases.atom</code> à l’adresse d’un dépôt GitHub public. Voici le flux de cette application.</p>" +
                code(releaseFeed) +
                "<p>Copiez la ligne dans <strong>Add feed</strong>. Pour suivre un autre projet, remplacez <code>egornomic/feedfold</code> par le propriétaire et le nom du dépôt.</p>",
            digest: "Add `/releases.atom` to a public GitHub repository URL to follow its releases.",
        },
        {
            id: 12,
            feedId: 1,
            title: "How big do you like your type?",
            hoursAgo: 126,
            summary: "Use the square brackets to change the reading size.",
            imageUrl: specimen("Aa", "#e7dfb3", "#5a471d"),
            html:
                "<p>Try <kbd>]</kbd> and <kbd>[</kbd> as you read. Watch where the last word lands.</p>" +
                "<h2>All 26 letters</h2><p>Sphinx of black quartz, judge my vow.</p>" +
                "<p><em>Pack my box with five dozen liquor jugs.</em></p>" +
                "<p><strong>The five boxing wizards jump quickly.</strong></p>",
            french:
                "<p>Essayez <kbd>]</kbd> et <kbd>[</kbd> en lisant. Regardez où tombe le dernier mot.</p>" +
                "<h2>Les 26 lettres</h2><p>Buvez de ce whisky que le patron juge fameux.</p>" +
                "<p><em>Portez ce vieux whisky au juge blond qui fume.</em></p>" +
                "<p><strong>Voix ambiguë d’un cœur qui au zéphyr préfère les jattes de kiwi.</strong></p>",
            digest: "Use **]** to increase the reading size and **[** to decrease it.",
        },
        {
            id: 13,
            feedId: 3,
            imageUrl: specimen("↔", "#c5dace", "#205344"),
            title: "Right to left, then back again",
            hoursAgo: 154,
            summary: "English, Arabic, Hebrew and Japanese on the same page.",
            html: `<p>Each line says the same thing.</p>${languages}`,
            french: `<p>Chaque ligne dit la même chose.</p>${languages}`,
            digest: "Arabic and Hebrew start on the right. The English and Japanese lines start on the left.",
        },
        {
            id: 14,
            feedId: 4,
            title: "Keep the quote. Lose the footer.",
            hoursAgo: 180,
            summary: "Select “Sent to you” and choose “Hide from article”.",
            imageUrl: specimen("“ ”", "#d3d9ce", "#354333"),
            html:
                "<p>From Pascal’s sixteenth letter, translated from French.</p>" +
                quotation(
                    "I’ve made this letter longer only because I didn’t have time to make it shorter.",
                ) +
                "<hr><p>Sent to you because you subscribed to this sample newsletter. Manage your subscription or unsubscribe.</p>",
            french:
                "<p>Extrait de la seizième lettre de Pascal.</p>" +
                quotation(
                    "Je n’ai fait celle-ci plus longue que parce que je n’ai pas eu le loisir de la faire plus courte.",
                ) +
                "<hr><p>Vous recevez ce message car vous êtes abonné à cette lettre de démonstration. Gérer votre abonnement ou vous désinscrire.</p>",
            digest: "Pascal says he lacked the time to write a shorter letter. Select the newsletter footer to create a rule that folds it away.",
        },
        {
            id: 15,
            feedId: 7,
            title: "Where do read articles go?",
            hoursAgo: 220,
            summary: "Star this recipe to keep it in Saved.",
            html:
                "<p>This recipe has already left <strong>Unread</strong>. Select the star or press <kbd>S</kbd> to keep it in <strong>Saved</strong>.</p>" +
                "<h2>Quick pickles</h2><p>Slice half a cucumber into a bowl. Add rice vinegar, a pinch of sugar and a pinch of salt. Toss and leave for ten minutes.</p>",
            french:
                "<p>Cette recette a déjà quitté <strong>Unread</strong>. Sélectionnez l’étoile ou appuyez sur <kbd>S</kbd> pour la garder dans <strong>Saved</strong>.</p>" +
                "<h2>Concombre express</h2><p>Émincez un demi-concombre dans un bol. Ajoutez du vinaigre de riz, une pincée de sucre et une pincée de sel. Mélangez et laissez reposer dix minutes.</p>",
            digest: "Toss cucumber slices with rice vinegar, sugar and salt. Wait ten minutes.",
            isRead: true,
        },
        {
            id: 16,
            feedId: 5,
            title: "Two requests, five seconds apart",
            hoursAgo: 120,
            summary: "A rule marked this log as read. Find the missing hour.",
            html:
                "<p>One request on each side of the clock change.</p>" +
                logs +
                "<p>In UTC, those times are <samp>07:59:58</samp> and <samp>08:00:03</samp>.</p>",
            french:
                "<p>Une requête de chaque côté du changement d’heure.</p>" +
                logs +
                "<p>En UTC, les horaires sont <samp>07:59:58</samp> et <samp>08:00:03</samp>.</p>",
            digest: "The two requests are five seconds apart. The clock moved back an hour between them.",
        },
        {
            id: 18,
            feedId: 4,
            title: "Sponsored · Filter example",
            hoursAgo: 12,
            summary: "A rule matched the first word of this headline.",
            html: "<p>Open <strong>Rules → Hide sponsored posts</strong> to see why this post is hidden.</p>",
            french: "<p>Ouvrez <strong>Rules → Hide sponsored posts</strong> pour voir pourquoi cet article est masqué.</p>",
            digest: "This headline matched the rule **Hide sponsored posts**.",
        },
    ];
    const samples: DemoData["samples"] = new Map();
    const articles = articleSpecs.map((spec): Article => {
        const feed = feedsById.get(spec.feedId);
        assert(feed, `Demo feed ${spec.feedId} is missing.`);
        const publishedAt =
            spec.publishedAt === undefined
                ? before(now, spec.hoursAgo)
                : spec.publishedAt;
        const media = youtubeMediaFromUrl(spec.url ?? null);
        samples.set(spec.id, {
            digest: spec.digest,
            french: spec.french,
            fullFrench: spec.full?.french,
        });

        return {
            id: spec.id,
            feedId: feed.id,
            feedTitle: feed.title,
            feedSourceKind: feed.sourceKind,
            folderId: feed.folderId,
            title: spec.title,
            url: spec.url ?? null,
            author: spec.author ?? null,
            publishedAt,
            discoveredAt: publishedAt,
            summary: spec.summary,
            imageUrl: spec.imageUrl ?? media?.thumbnailUrl ?? null,
            media,
            feedContentHtml: spec.html,
            contentHtml: spec.full?.html ?? null,
            contentSource: spec.full ? "article" : "feed",
            extractionStatus: spec.full ? "complete" : "feed",
            extractionError: null,
            aiSummary: null,
            isRead: spec.isRead ?? false,
            isSaved: spec.isSaved ?? false,
        };
    });

    const settings: AppSettings = {
        ordering: DEFAULT_ARTICLE_ORDERING,
        sortDirection: "newest",
        pollIntervalMinutes: 30,
        duplicateArticleWindowDays: 7,
        singleKeyShortcuts: true,
        markReadOnScroll: false,
        showYouTubeDescriptions: true,
        translationLanguage: "French",
        summaryPrompt: "Give me the main point in one or two sentences.",
        translationPrompt: "Keep the writer’s voice and the paragraph breaks.",
        customPrompts: [
            {
                id: "clipping",
                name: "Make a clipping",
                prompt: "Quote the feed preview and credit the source.",
            },
        ],
    };
    const aiSettings: AiSettings = {
        credentialStorageAvailable: true,
        providers: [
            {
                id: "openai",
                label: "OpenAI",
                configured: true,
                defaultModel: "demo",
                models: [{ id: "demo", label: "Demo model" }],
            },
            {
                id: "gemini",
                label: "Google Gemini",
                configured: false,
                defaultModel: "demo",
                models: [{ id: "demo", label: "Demo model" }],
            },
            {
                id: "anthropic",
                label: "Anthropic",
                configured: false,
                defaultModel: "demo",
                models: [{ id: "demo", label: "Demo model" }],
            },
        ],
        features: { articleSummary: { provider: "openai", model: "demo" } },
    };
    const rules: Rule[] = [
        {
            id: 1,
            name: "Hide sponsored posts",
            feedId: null,
            folderId: null,
            conditions: [{ field: "any", pattern: "sponsored" }],
            conditionOperator: "and",
            action: "hide",
            enabled: true,
            matchedCount: 1,
            createdAt: before(now, 24 * 45),
            updatedAt: before(now, 24 * 45),
        },
        {
            id: 2,
            name: "Mark server logs as read",
            feedId: 5,
            folderId: null,
            conditions: [{ field: "content", pattern: "GET /" }],
            conditionOperator: "and",
            action: "mark_read",
            enabled: true,
            matchedCount: 1,
            createdAt: before(now, 24 * 20),
            updatedAt: before(now, 24 * 20),
        },
        {
            id: 3,
            name: "Hide sponsor paragraphs",
            feedId: 4,
            folderId: null,
            conditions: [
                {
                    field: "paragraph",
                    pattern: "This issue is brought to you by",
                    wholeWords: true,
                    target: "paragraph",
                },
            ],
            conditionOperator: "and",
            action: "hide_content",
            enabled: true,
            matchedCount: 1,
            createdAt: before(now, 24 * 10),
            updatedAt: before(now, 24 * 10),
        },
    ];

    return { articles, feeds, folders, rules, settings, aiSettings, samples };
}
