import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { ACCOUNT_PATHS, matchAppRoute } from "../../shared/app-routes.js";
import { socialUrlMetadata } from "../../shared/social-metadata.js";
import { sessionToken } from "./session.js";
import { registerFiles, sendFile } from "./static-files.js";

export interface SiteOptions {
    staticDir?: string;
    demoDir?: string;
    publicOrigin?: string;
}

export async function registerSite(app: FastifyInstance, options: SiteOptions) {
    const { staticDir, publicOrigin } = options;
    if (!staticDir || !existsSync(join(staticDir, "index.html"))) {
        return;
    }
    const homepagePath = join(staticDir, "index.html");
    const demoDir =
        options.demoDir && existsSync(join(options.demoDir, "index.html"))
            ? options.demoDir
            : undefined;
    const metadata = [
        publicOrigin && socialUrlMetadata(`${publicOrigin}/`),
        demoDir && '<meta name="feedfold-demo" content="/demo/">',
    ]
        .filter(Boolean)
        .join("\n");
    const preloadsPath = join(staticDir, ".landing-preloads");
    const signedOut = '<meta name="feedfold-signed-out" content="true">';
    const coverHead = [
        signedOut,
        existsSync(preloadsPath) && (await readFile(preloadsPath, "utf8")),
    ]
        .filter(Boolean)
        .join("\n");
    const sessionPreload =
        '<link rel="preload" href="/api/auth/session" as="fetch" crossorigin>';
    const sendHomepage = async (reply: FastifyReply) => {
        // The worker saves /index.html for all routes and accounts.
        // Let the cached app check once. WebKit repeats a preloaded check.
        const route = reply.request.routeOptions.url;
        let head = "";
        if (route !== "/index.html") {
            reply.header("Vary", "Cookie");
            if (sessionToken(reply.request.headers.cookie)) {
                head = sessionPreload;
            } else {
                head = route === "/" ? coverHead : signedOut;
            }
        }
        const homepageHtml = await readFile(homepagePath, "utf8");
        const homepage = homepageHtml.replace(
            "</head>",
            `${head}\n${metadata}\n</head>`,
        );
        return reply
            .type("text/html; charset=utf-8")
            .header("Cache-Control", "no-cache")
            .header("Content-Length", Buffer.byteLength(homepage))
            .send(reply.request.method === "HEAD" ? undefined : homepage);
    };
    for (const path of ["/", "/index.html", ...ACCOUNT_PATHS]) {
        app.route({
            method: ["GET", "HEAD"],
            url: path,
            handler: (_request, reply) => sendHomepage(reply),
        });
    }
    app.get("/.well-known/security.txt", (_request, reply) =>
        sendFile(reply, staticDir, ".well-known/security.txt"),
    );
    app.get("/robots.txt", (_request, reply) =>
        reply
            .type("text/plain; charset=utf-8")
            .header("Cache-Control", "no-cache")
            .send(
                `User-agent: *\nAllow: /\n${
                    publicOrigin ? `Sitemap: ${publicOrigin}/sitemap.xml\n` : ""
                }`,
            ),
    );
    for (const page of ["privacy", "terms"]) {
        app.get(`/${page}`, (_request, reply) =>
            sendFile(reply, staticDir, `legal/${page}.html`),
        );
        app.get(`/${page}/`, (_request, reply) =>
            reply.redirect(`/${page}`, 308),
        );
    }
    if (demoDir) {
        app.get("/demo", (_request, reply) => reply.redirect("/demo/", 308));
        await registerFiles(app, demoDir, "/demo/");
        for (const path of ["/demo/", "/demo/index.html"]) {
            app.get(path, (_request, reply) =>
                sendFile(reply, demoDir, "index.html"),
            );
        }
    }
    await registerFiles(app, staticDir, "/");
    app.setNotFoundHandler((request, reply) => {
        const pathname = request.url.split("?", 1)[0] ?? "";
        if (request.method === "GET" || request.method === "HEAD") {
            if (demoDir && matchAppRoute(pathname, "", "/demo")) {
                return sendFile(reply, demoDir, "index.html");
            }
            if (matchAppRoute(pathname, "", "/")) {
                return sendHomepage(reply);
            }
        }
        return reply
            .code(404)
            .header("Cache-Control", "no-store")
            .send({ error: "This page does not exist." });
    });
}
