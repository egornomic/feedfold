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
    samples: Map<number, { digest: string; french: string }>;
}

export const DEMO_RELEASE_ARTICLE_ID = 17;

interface DemoArticleBase {
    id: number;
    feedId: number;
    title: string;
    author: string;
    summary: string;
    section?: string;
    paragraphs: string[];
    digest: string;
    french: string[];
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

const IMAGE_PARAMS = "auto=format&fit=crop&w=720&q=82";

function paragraphHtml(paragraphs: string[]): string {
    return paragraphs.map((text) => `<p>${text}</p>`).join("");
}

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

export function createDemoData(now = new Date()): DemoData {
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
            name: "Print & signs",
            position: 1,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
        {
            id: 2,
            parentId: 1,
            name: "Wayfinding",
            position: 0,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
        {
            id: 3,
            parentId: null,
            name: "Morrow",
            position: 2,
            ordering: null,
            sortDirection: "oldest",
            unreadCount: 0,
        },
        {
            id: 4,
            parentId: null,
            name: "Home lab",
            position: 3,
            ordering: null,
            sortDirection: null,
            unreadCount: 0,
        },
    ];
    const feeds = [
        createFeed(8, "releases", createdAt, {
            folderId: 5,
            source: {
                feedUrl: "https://github.com/egornomic/feedfold/releases.atom",
                siteUrl: "https://github.com/egornomic/feedfold/releases",
            },
        }),
        createFeed(1, "Overprint", createdAt, { folderId: 1 }),
        createFeed(2, "Room Tone", createdAt),
        createFeed(3, "This Way Up", createdAt, { folderId: 2 }),
        createFeed(4, "The Morrow Post", createdAt, { folderId: 3 }),
        createFeed(5, "Localhost", createdAt, { folderId: 4 }),
        createFeed(6, "On the Bench", createdAt, { folderId: 4 }),
        createFeed(7, "The Film Club", createdAt, { folderId: 3 }),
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
                "Read a serial from chapter one and still get today’s news first. You can now set the reading order for each feed.",
            section: "Try it in a feed",
            paragraphs: [
                "Open <strong>Feed settings → Article order</strong> and choose <strong>Oldest first</strong>. The other feeds in the folder keep their order.",
                "Choose <strong>Use folder order</strong> to switch back.",
                "This release also fixes gaps in long article lists. Rules now find phrases that span a link and ignore the HTML behind it.",
                "<strong>Self-hosting?</strong> Back up your database before you upgrade. The Compose file now uses the settings for feedfold.com, including open registration.",
            ],
            digest: "Version 1.2.0 adds per-feed reading order and fixes paging and text matching. Check the Compose settings before upgrading.",
            french: [
                "Lisez un feuilleton dès le premier chapitre tout en gardant les nouvelles du jour en tête de liste. Vous pouvez désormais choisir l’ordre de lecture de chaque flux.",
                "<strong>À essayer dans un flux</strong>",
                "Dans <strong>Feed settings → Article order</strong>, choisissez <strong>Oldest first</strong>. Les autres flux du dossier gardent leur ordre de lecture.",
                "Choisissez <strong>Use folder order</strong> pour rétablir l’ordre du dossier.",
                "Cette version corrige aussi les omissions dans les longues listes d’articles. Les règles repèrent désormais les expressions qui contiennent un lien et ignorent le code HTML.",
                "<strong>Vous hébergez feedfold ?</strong> Sauvegardez votre base de données avant la mise à jour. Le fichier Compose reprend désormais les réglages de feedfold.com, y compris les inscriptions ouvertes.",
            ],
            isSaved: true,
        },
        {
            id: 1,
            feedId: 1,
            title: "The bus still stops at the Palace",
            author: "Mara Bell",
            hoursAgo: 2,
            summary:
                "The Palace burned down in 1974. Every time I take it off the bus map, somebody writes to tell me how to get there.",
            paragraphs: [
                "This year I had a letter from a boy of nine. He drew me a much better map than mine, with a little row of teeth where the road goes over the cattle guard.",
                "I took his drawing and a proof of the new timetable out on the Six. At the empty lot on Juniper I pulled the cord.",
                "“Palace?” the driver asked.",
                "I nodded.",
                "“Stay on. We moved it.”",
                "Two blocks farther on she let me off under a cottonwood.",
                "On the boy’s map I’d taken it for a green thumbprint.",
            ],
            digest: "A boy’s hand-drawn map gets the Palace stop right. The theater is gone and the stop has moved two blocks, but the name stuck.",
            french: [
                "Le Palace a brûlé en 1974. Chaque fois que je le retire du plan des bus, quelqu’un m’écrit pour m’expliquer comment y aller.",
                "Cette année, j’ai reçu une lettre d’un garçon de neuf ans. Il m’a dessiné un plan bien meilleur que le mien, avec une petite rangée de dents là où la route passe sur la grille à bétail.",
                "J’ai pris le 6 avec son dessin et une épreuve du nouvel horaire. À la hauteur du terrain vague de la rue Juniper, j’ai tiré sur le cordon.",
                "« Le Palace ? » m’a demandé la conductrice.",
                "J’ai fait oui de la tête.",
                "« Restez là. On l’a déplacé. »",
                "Deux rues plus loin, elle m’a déposée sous un peuplier.",
                "Sur le plan du gamin, j’avais pris l’arbre pour une empreinte de pouce verte.",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?" +
                IMAGE_PARAMS,
        },
        {
            id: 2,
            feedId: 2,
            title: "Six hours of work, one minute of silence",
            author: "Jonas Reed",
            hoursAgo: 5,
            summary:
                "The library wanted a recording of the reading room with nobody in it. Here’s the sheet I sent in with my invoice.",
            paragraphs: [
                "<strong>7:04</strong> Radiators. Try again in June.",
                "<strong>8:12</strong> Someone returns a book through the slot. Long slide, soft thud. Very good. Save separately.",
                "<strong>9:40</strong> A whole minute, clean. On playback, the unmistakable sound of me holding my breath.",
                "<strong>11:16</strong> Took the cable out under the door. Sat in the hall.",
                "<strong>12:58</strong> Sixty seconds of the building ticking in the sun.",
                "They went with the book.",
            ],
            digest: "After six hours of takes, the library chose the sound of a book sliding through the return slot.",
            french: [
                "La bibliothèque voulait un enregistrement de la salle de lecture vide. Voici la feuille que j’ai jointe à ma facture.",
                "<strong>7 h 04</strong> Radiateurs. Réessayer en juin.",
                "<strong>8 h 12</strong> Quelqu’un rend un livre par la trappe. Longue glissade, petit bruit mat. Très bien. Garder à part.",
                "<strong>9 h 40</strong> Une minute entière, impeccable. À la réécoute, aucun doute, on m’entend retenir mon souffle.",
                "<strong>11 h 16</strong> Passé le câble sous la porte. Assis dans le couloir.",
                "<strong>12 h 58</strong> Soixante secondes de petits craquements du bâtiment au soleil.",
                "Ils ont choisi le livre.",
            ],
        },
        {
            id: 3,
            feedId: 3,
            title: "An arrow is a terrible thing to center",
            author: "Inez Park",
            hoursAgo: 9,
            summary:
                "I put the arrow exactly halfway between the two doors. All morning, parcels kept turning up in Accounting.",
            paragraphs: [
                "It pointed right. So did the arrow at the next turn, which you could see through the glass. From the lobby they made a handsome pair.",
                "Then I watched a man with a parcel walk up to the sign, turn right on the spot and go straight down the hall. He’d followed my directions to the letter.",
                "I put a strip of masking tape on the right-hand door and wrote <strong>DELIVERIES</strong> on it.",
                "We’re waiting for the vinyl. I’ve asked the installer to put it exactly where the tape is, including the slight list to port.",
            ],
            digest: "A centered arrow sent couriers down the hall. Putting the word “Deliveries” on the door itself settled the question.",
            french: [
                "J’ai placé la flèche à égale distance des deux portes. Toute la matinée, les colis ont continué à arriver à la comptabilité.",
                "Elle pointait vers la droite. Celle du tournant suivant aussi, et on la voyait à travers la vitre. Depuis le hall, elles formaient un joli couple.",
                "Puis j’ai vu un homme avec un colis s’approcher du panneau, pivoter à droite et s’engager dans le couloir. Il avait suivi mes indications à la lettre.",
                "J’ai collé du ruban de masquage sur la porte de droite et j’y ai écrit <strong>LIVRAISONS</strong>.",
                "On attend le lettrage en vinyle. J’ai demandé au poseur de le mettre exactement à la place du ruban, léger penchant à bâbord compris.",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1497366754035-f200968a6e72?" +
                IMAGE_PARAMS,
        },
        {
            id: 4,
            feedId: 1,
            title: "Ticket no. 401",
            author: "Mara Bell",
            hoursAgo: 15,
            summary:
                "Elena brought in the last ticket the Palace ever sold. She wants a hundred more, starting with the next number.",
            paragraphs: [
                "It’s the color of the inside of a peach. There’s a little crescent missing where the usher punched it, and on the back, in pencil, the price of a water pump.",
                "“Can you match it?”",
                "I can get close on the pink. I still have her father’s numbering machine. On every fourth pull the last digit sits a hair too high. It does on her stub, too.",
                "I did ask about the water pump.",
                "“That was my father. He’d do the books in there between shows.”",
            ],
            digest: "Mara is printing the Palace’s next hundred tickets on the same slightly crooked numbering machine.",
            french: [
                "Elena m’a apporté le dernier billet vendu par le Palace. Elle en veut cent autres, à partir du numéro suivant.",
                "Il a la couleur de la chair d’une pêche. Il lui manque un petit croissant à l’endroit où l’ouvreur l’a poinçonné. Au dos, au crayon, le prix d’une pompe à eau.",
                "« Tu peux me faire le même ? »",
                "Pour le rose, je devrais y arriver. J’ai encore le numéroteur de son père. Une fois sur quatre, le dernier chiffre est un cheveu trop haut. Sur son billet aussi.",
                "J’ai quand même posé la question de la pompe à eau.",
                "« Ça, c’était mon père. Il faisait ses comptes dans la salle entre deux séances. »",
            ],
        },
        {
            id: 5,
            feedId: 2,
            title: "A round for one voice",
            author: "Jonas Reed",
            hoursAgo: 22,
            summary:
                "On the trail above the quarry there’s a stretch of about eleven paces where you can sing a round with yourself.",
            paragraphs: [
                "Start at the split boulder. Face the pale cut in the hill and sing the first four notes of something you know very well. Walk slowly.",
                "At first all you get back is the last vowel. Then, for a few yards, the whole phrase comes back from the rock on your left, with a thinner version of it just behind you.",
                "I spent the better part of the afternoon there. Coming down I met a woman who’d been weeding her onions in the valley.",
                "She knew the second verse.",
            ],
            digest: "Near the split boulder above the quarry, two rock faces send a singer’s voice back at different times.",
            french: [
                "Sur le sentier au-dessus de la carrière, il y a une dizaine de pas où l’on peut chanter en canon tout seul.",
                "Partez du rocher fendu. Face à l’entaille claire dans la colline, chantez les quatre premières notes d’un air que vous connaissez par cœur. Marchez lentement.",
                "D’abord, seule la dernière voyelle vous revient. Puis, sur quelques mètres, le rocher à gauche vous renvoie la phrase entière, suivie d’une voix plus fluette juste derrière vous.",
                "J’y ai passé presque tout l’après-midi. En redescendant, j’ai croisé une femme qui avait désherbé ses oignons dans la vallée.",
                "Elle connaissait le deuxième couplet.",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?" +
                IMAGE_PARAMS,
        },
        {
            id: 6,
            feedId: 4,
            title: "Correction",
            author: "Nadia Okafor",
            hoursAgo: 30,
            summary:
                "On Saturday we wrote, “The Palace was Morrow’s only movie theater.” We have since received a program.",
            paragraphs: ["The Post regrets the tense."],
            digest: "The Morrow Post changes “was” to “is” after receiving a program for the Palace.",
            french: [
                "Dans notre édition de samedi, nous écrivions « Le Palace était le seul cinéma de Morrow. » Depuis, nous avons reçu le programme.",
                "Le Post regrette d’avoir employé le passé.",
            ],
        },
        {
            id: 7,
            feedId: 6,
            title: "Please leave the hum",
            author: "Ari Sol",
            hoursAgo: 40,
            summary:
                "Someone brought in a blue transistor radio with a note taped over the speaker. I’d never had that request before.",
            paragraphs: [
                "The first quarter turn of the volume wheel did nothing. Then you got the farm report at a volume suitable for the entire farm.",
                "I cleaned the contacts and spent an hour trying to get the thing to hum. On batteries, dead quiet. With the little wall adapter from the bag, there it was.",
                "When the owner came to collect it, she tuned to a gap between stations and held the speaker to her ear.",
                "“Dad used to listen to the ball game in the kitchen,” she said. “From upstairs, that’s all you could hear.”",
            ],
            digest: "The radio’s volume wheel needed cleaning. Its owner wanted to keep the hum because it was the sound of her father listening to baseball downstairs.",
            french: [
                "On m’a apporté un transistor bleu avec un mot collé sur le haut-parleur. On ne m’avait encore jamais demandé de laisser le bourdonnement.",
                "La molette du volume tournait d’un quart de tour dans le vide. Puis le bulletin agricole retentissait assez fort pour toute la ferme.",
                "J’ai nettoyé les contacts et passé une heure à essayer de faire bourdonner la bête. Sur piles, silence absolu. Avec le petit adaptateur du sac, le voilà.",
                "Quand la propriétaire est venue le chercher, elle a calé le poste entre deux stations et porté le haut-parleur à son oreille.",
                "« Papa écoutait le baseball dans la cuisine, m’a-t-elle dit. De l’étage, on n’entendait que ça. »",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1518770660439-4636190af475?" +
                IMAGE_PARAMS,
        },
        {
            id: 8,
            feedId: 7,
            title: "One night at the Palace",
            author: "Elena Voss",
            hoursAgo: 52,
            summary:
                "Friday at dusk, in the empty lot on Juniper. Bring a folding chair. If you have a white garage door, we’d still like to hear from you.",
            section: "On the bill",
            paragraphs: [
                "<em>First Snow</em> 8 mm, silent, 3 min. The entire winter of 1962, according to my mother. According to my aunt, one Wednesday.",
                "<em>County Fair</em> 16 mm, color, 11 min. Watch the top left corner during the pie judging. That’s the only footage we’ve found of the Palace with all its lights on.",
                "<em>Leaving the Palace</em> Running time unknown. We’ll shoot this one as you go out.",
                "Admission is free. Please take a ticket anyway.",
            ],
            digest: "The film club will screen two home movies on Juniper on Friday and film the audience leaving. Bring a chair.",
            french: [
                "Vendredi à la tombée du jour, sur le terrain vague de la rue Juniper. Apportez une chaise pliante. Si vous avez une porte de garage blanche, on cherche toujours.",
                "<strong>Au programme</strong>",
                "<em>Première neige</em> 8 mm, muet, 3 min. Tout l’hiver 1962, d’après ma mère. Un mercredi, d’après ma tante.",
                "<em>La Foire du comté</em> 16 mm, couleur, 11 min. Pendant le concours de tartes, regardez en haut à gauche. Ce sont les seules images qu’on ait trouvées du Palace tout allumé.",
                "<em>Sortie du Palace</em> Durée inconnue. Celui-là, on le tournera à votre sortie.",
                "Entrée libre. Prenez quand même un billet.",
            ],
        },
        {
            id: 9,
            feedId: 3,
            title: "The view from the wrong end of a queue",
            author: "Inez Park",
            hoursAgo: 66,
            summary:
                "The permit office has a beautiful sign telling you which forms to fill out. You can read it once you get to the counter.",
            paragraphs: [
                "The clerk keeps a second copy, folded into quarters, in her cardigan. Every ten minutes or so she walks it back to the end of the line.",
                "By lunchtime the paper is soft as a dollar bill.",
                "I asked her to show me where she’d put a permanent sign. She pointed out the window to the bus shelter.",
            ],
            digest: "A clerk walks the permit instructions to the back of the line. She’d put a permanent copy at the bus shelter.",
            french: [
                "Au bureau des permis, un très beau panneau indique les formulaires à remplir. On peut le lire une fois arrivé au guichet.",
                "L’employée en garde un deuxième exemplaire plié en quatre dans son gilet. Toutes les dix minutes environ, elle l’apporte au bout de la file.",
                "À midi, le papier est souple comme un billet d’un dollar.",
                "Je lui ai demandé où elle installerait un panneau permanent. Par la fenêtre, elle m’a montré l’abribus.",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1483058712412-4245e9b90334?" +
                IMAGE_PARAMS,
        },
        {
            id: 10,
            feedId: 6,
            title: "Winter hours for a solar-powered server",
            author: "Ari Sol",
            hoursAgo: 82,
            summary:
                "The camera at the pass spent its last watt-hour showing us a lovely black rectangle. At sunrise, when the plow drivers checked it, the battery was flat.",
            section: "The new schedule",
            paragraphs: [
                "The box on the ridge now wakes up at first light, takes one picture, sends it down to the library and goes back to sleep. If the battery has had a good morning, we get another picture at noon.",
                "The library serves the last frame all day. I burned the date and time into the image because the drivers send each other screenshots.",
                "Yesterday’s test image was a close study of my left glove. It’s still up there if you’re quick.",
            ],
            digest: "The ridge camera now sends a dated photo to the library at dawn, then sleeps to save power. The library keeps the photo online.",
            french: [
                "La caméra du col a dépensé son dernier wattheure à nous montrer un joli rectangle noir. Au lever du soleil, quand les conducteurs de chasse-neige ont voulu y jeter un œil, la batterie était à plat.",
                "<strong>Le nouvel horaire</strong>",
                "Le boîtier sur la crête se réveille désormais aux premières lueurs du jour, prend une photo, l’envoie à la bibliothèque et se rendort. Si la batterie a passé une bonne matinée, on en reçoit une autre à midi.",
                "La bibliothèque diffuse la dernière image toute la journée. J’y ai incrusté la date et l’heure parce que les conducteurs s’envoient des captures d’écran.",
                "La photo d’essai d’hier était une étude en gros plan de mon gant gauche. Dépêchez-vous, elle y est encore.",
            ],
        },
        {
            id: 11,
            feedId: 5,
            title: "A backup you can smell",
            author: "Samir Chen",
            hoursAgo: 104,
            summary:
                "Every Friday I restore the bakery’s order database to a spare computer and print Saturday’s bake list from the copy.",
            paragraphs: [
                "We used to have a green check mark in an email. It meant a file had arrived on the other machine. For most of April that file was an empty database from a directory I’d stopped using in March.",
                "Now the spare has the only printer.",
                "At four in the morning, Rosa puts a floury tick next to each line as it goes into the oven. She saves the sheets in a binder marked <em>Disaster Recovery</em>. The binder was her idea.",
            ],
            digest: "After a month of empty backups, the bakery started printing Saturday’s orders from a restored copy every Friday.",
            french: [
                "Tous les vendredis, je restaure la base de données des commandes de la boulangerie sur un ordinateur de secours. C’est de cette copie que je tire la feuille de cuisson du samedi.",
                "Avant, on recevait une coche verte par mail. Ça voulait dire qu’un fichier était arrivé sur l’autre machine. Pendant presque tout le mois d’avril, c’était une base vide provenant d’un dossier que j’avais abandonné en mars.",
                "Maintenant, la seule imprimante est branchée sur la machine de secours.",
                "À quatre heures du matin, Rosa coche chaque ligne d’un doigt farineux au moment d’enfourner. Elle range les feuilles dans un classeur marqué <em>Plan de reprise après sinistre</em>. Le classeur, c’est son idée.",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1497366811353-6870744d04b2?" +
                IMAGE_PARAMS,
        },
        {
            id: 12,
            feedId: 1,
            title: "Recipe for a red that won’t photograph",
            author: "Mara Bell",
            hoursAgo: 126,
            summary:
                "Two parts warm red, one part orange, the tip of a knife of black. Mix on glass. Keep a clean rag handy.",
            paragraphs: [
                "Pull a proof on the stock you’re going to use. The white sheet from the copier will make a liar of you.",
                "Pin the proof to the wall and go to lunch.",
                "When you come back, look at it from the door. If you like it, cut the sheet in half. Mail one piece to the client and staple the other to the job envelope.",
                "On the envelope, in a space I keep meaning to make larger, write down exactly what you meant by <em>the tip of a knife</em>.",
            ],
            digest: "Proof the ink on the final paper. Once it dries, keep half the sheet with the mixing notes and mail the other half to the client.",
            french: [
                "Deux parts de rouge chaud, une part d’orange, une pointe de couteau de noir. Mélanger sur verre. Garder un chiffon propre à portée de main.",
                "Tirez une épreuve sur le papier du tirage. La feuille blanche du photocopieur vous fera mentir.",
                "Épinglez l’épreuve au mur et allez déjeuner.",
                "En rentrant, regardez-la depuis la porte. Si elle vous plaît, coupez la feuille en deux. Envoyez-en une moitié au client et agrafez l’autre à la pochette de la commande.",
                "Sur la pochette, dans une case que je me promets toujours d’agrandir, notez exactement ce que vous entendiez par <em>une pointe de couteau</em>.",
            ],
        },
        {
            id: 13,
            feedId: 3,
            title: "Two ground floors",
            author: "Inez Park",
            hoursAgo: 154,
            summary:
                "Enter the museum from the hill and you’re on the ground floor. Enter from the river and you’re on the ground floor. Between them are four flights of stairs.",
            paragraphs: [
                "The old elevator had two buttons marked G. One had a small fish scratched into it with the point of a key.",
                "The museum sent me six years of visitor surveys. I’d rather find whoever drew the fish.",
            ],
            digest: "Both museum entrances are at street level. A fish scratched into one elevator button tells visitors which one leads to the river.",
            french: [
                "Entrez au musée côté colline, vous êtes au rez-de-chaussée. Entrez côté rivière, vous êtes au rez-de-chaussée. Entre les deux, quatre volées d’escaliers.",
                "Dans l’ancien ascenseur, deux boutons portaient la lettre G. Sur l’un des deux, quelqu’un avait gravé un petit poisson avec la pointe d’une clé.",
                "Le musée m’a envoyé six ans de questionnaires de satisfaction. J’aimerais mieux retrouver la personne qui a dessiné le poisson.",
            ],
            imageUrl:
                "https://images.unsplash.com/photo-1518005020951-eccb494ad742?" +
                IMAGE_PARAMS,
        },
        {
            id: 14,
            feedId: 4,
            title: "Classifieds, 12¢ a word",
            author: "Nadia Okafor",
            hoursAgo: 180,
            summary:
                "WANTED Home movies of the county fair. Especially the year the pie tent blew over. Please leave reels at the desk of the Morrow Post.",
            paragraphs: [
                "<strong>FOUND</strong> One good leather glove, left hand, on the road up to the pass. Claim at the library.",
                "<strong>FOR TRADE</strong> Twelve folding chairs for twelve that fold. Film club, Juniper Street.",
                "<strong>PERSONAL</strong> Ed, it was the Palace. I still have the ticket. You wore that brown suit in August.",
            ],
            digest: "This week’s classifieds include a call for fair footage, a lost glove, a chair swap and a message for Ed.",
            french: [
                "RECHERCHE Films de famille tournés à la foire du comté. Surtout l’année où la tente du concours de tartes s’est envolée. Déposer les bobines à l’accueil du Morrow Post.",
                "<strong>TROUVÉ</strong> Un beau gant de cuir, main gauche, sur la route du col. À réclamer à la bibliothèque.",
                "<strong>ÉCHANGE</strong> Douze chaises pliantes contre douze qui se plient. Ciné-club, rue Juniper.",
                "<strong>MESSAGE PERSONNEL</strong> Ed, c’était au Palace. J’ai encore le billet. Tu portais ce costume marron en plein mois d’août.",
            ],
        },
        {
            id: 15,
            feedId: 7,
            title: "Does anyone have a picture of the Palace?",
            author: "Elena Voss",
            hoursAgo: 220,
            summary:
                "I have forty-three photographs of people standing in front of the Palace. In nearly every one, somebody is pointing up.",
            paragraphs: [
                "I’d like to see what they’re pointing at.",
                "My father used to climb out on the marquee with a bucket of letters on Tuesdays. He’d take down the name of the old picture and put up the new one. On the way down he’d turn on the bulbs, even at noon, to see which ones had gone.",
                "If you have a photograph that goes up that high, I’d be grateful for a look. A few feet of movie film would do beautifully.",
            ],
            digest: "Elena is looking for a photo or film of the Palace marquee where her father used to change the lettering.",
            french: [
                "J’ai quarante-trois photos de gens devant le Palace. Sur presque toutes, quelqu’un pointe le doigt en l’air.",
                "J’aimerais voir ce qu’ils montrent.",
                "Le mardi, mon père grimpait sur la marquise avec un seau de lettres. Il enlevait le titre du film précédent et posait celui du nouveau. En redescendant, il allumait les ampoules, même à midi, pour voir lesquelles avaient grillé.",
                "Si vous avez une photo qui monte jusque-là, j’aimerais beaucoup la voir. Quelques mètres de pellicule feraient très bien l’affaire.",
            ],
            isRead: true,
        },
        {
            id: 16,
            feedId: 5,
            title: "Five seconds in November",
            author: "Samir Chen",
            hoursAgo: 260,
            summary:
                "At 1:59 one Sunday morning, the library server got a request for the latest picture of the pass. The next one came in at 1:00, same morning.",
            paragraphs: [
                "I’ve spent years trimming the time zone off the end of each line to make the logs fit my terminal. Here are the two lines with the ends put back.",
                "<code>01:59:58 -0600 GET /pass.jpg</code><br><code>01:00:03 -0700 GET /pass.jpg</code>",
                "Five seconds. The clocks went back.",
            ],
            digest: "The server clock appeared to jump backward when daylight saving time ended. The UTC offsets show the requests were five seconds apart.",
            french: [
                "Un dimanche à 1 h 59, le serveur de la bibliothèque a reçu une demande pour la dernière photo du col. La suivante est arrivée à 1 h du matin, le même jour.",
                "Depuis des années, je coupe le fuseau horaire en fin de ligne pour que le journal tienne dans mon terminal. Voici les deux lignes avec leurs bouts.",
                "<code>01:59:58 -0600 GET /pass.jpg</code><br><code>01:00:03 -0700 GET /pass.jpg</code>",
                "Cinq secondes. On était passés à l’heure d’hiver.",
            ],
        },
        {
            id: 18,
            feedId: 4,
            title: "Sponsored · The best seat at the Palace",
            author: "Morrow Hardware",
            hoursAgo: 12,
            summary:
                "We have twelve folding chairs, freshly oiled. Pick one up on your way to the show and bring it back on Saturday.",
            paragraphs: [
                "No charge. We’d just like to see the picture.",
                "Would the person who borrowed our white garage door please leave the hinges in the coffee can by the loading dock?",
            ],
            digest: "Morrow Hardware is lending twelve folding chairs for Friday’s show. The store would like its hinges back.",
            french: [
                "Nous avons douze chaises pliantes, fraîchement huilées. Passez en prendre une en allant à la séance et rapportez-la samedi.",
                "C’est gratuit. On aimerait juste voir le film.",
                "La personne qui a emprunté notre porte de garage blanche pourrait-elle laisser les charnières dans la boîte à café près du quai de livraison ?",
            ],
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
        const contentHtml =
            `<p>${spec.summary}</p>` +
            (spec.section ? `<h2>${spec.section}</h2>` : "") +
            paragraphHtml(spec.paragraphs);
        samples.set(spec.id, {
            digest: spec.digest,
            french: paragraphHtml(spec.french),
        });

        return {
            id: spec.id,
            feedId: feed.id,
            feedTitle: feed.title,
            feedSourceKind: feed.sourceKind,
            folderId: feed.folderId,
            title: spec.title,
            url: spec.url ?? null,
            author: spec.author,
            publishedAt,
            discoveredAt: publishedAt,
            summary: spec.summary,
            imageUrl: spec.imageUrl ?? null,
            media: null,
            feedContentHtml: contentHtml,
            contentHtml,
            contentSource:
                spec.id === DEMO_RELEASE_ARTICLE_ID ? "feed" : "article",
            extractionStatus: "complete",
            extractionError: null,
            aiSummary:
                spec.id === 1
                    ? {
                          text: spec.digest,
                          promptId: null,
                          provider: "openai",
                          model: "demo",
                          sourceKind: "full",
                          generatedAt: new Date(
                              Date.parse(publishedAt) + 6 * 60 * 1_000,
                          ).toISOString(),
                          usage: { inputTokens: null, outputTokens: null },
                          grounding: null,
                      }
                    : null,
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
        summaryPrompt: "Tell me what happened in one or two sentences.",
        translationPrompt: "Keep the writer’s voice and the paragraph breaks.",
        customPrompts: [
            {
                id: "clipping",
                name: "Make a clipping",
                prompt: "Quote the opening paragraph and credit the writer and publication.",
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
    ];

    return { articles, feeds, folders, rules, settings, aiSettings, samples };
}
