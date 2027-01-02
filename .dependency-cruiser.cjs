const forbid = (name, from, to) => ({
    name,
    severity: "error",
    from: { path: from },
    to: { path: to },
});

module.exports = {
    forbidden: [
        {
            name: "no-cycles",
            severity: "error",
            from: {},
            to: { circular: true },
        },
        forbid(
            "production-only",
            "^src/",
            "^(tests|scripts|\\.codex|\\.github)/",
        ),
        forbid("shared-is-portable", "^src/shared/", "^src/(?!shared/)"),
        forbid(
            "browser-is-portable",
            "^src/(client|demo)/",
            "^src/(desktop|server)/",
        ),
        forbid(
            "server-is-host-independent",
            "^src/server/",
            "^src/(client|desktop|demo)/",
        ),
        forbid(
            "desktop-uses-runtime",
            "^src/desktop/",
            "^src/(client|demo|server/(http|features/feeds))/",
        ),
        forbid(
            "demo-data-is-independent",
            "^src/demo/(?!development/|client\\.ts$)",
            "^src/client/",
        ),
        forbid(
            "client-foundations",
            "^src/client/(api|platform|session|library|ui)/",
            "^src/client/(features|app)/",
        ),
        forbid(
            "features-do-not-compose-app",
            "^src/client/features/",
            "^src/client/app/",
        ),
        {
            name: "no-feature-cycles",
            scope: "folder",
            severity: "error",
            from: { path: "^src/(client|server)/features/[^/]+$" },
            to: {
                path: "^src/(client|server)/features/[^/]+$",
                circular: true,
            },
        },
        forbid(
            "only-api-selects-transport",
            "^src/client/(?!api/)",
            "^src/client/api/(browser|desktop)-api\\.ts$",
        ),
        forbid(
            "transports-do-not-build-client",
            "^src/client/api/(browser|desktop)-api\\.ts$",
            "^src/client/api/api(-client)?\\.ts$",
        ),
        forbid(
            "server-features-use-domain-inputs",
            "^src/server/features/",
            "^src/(server/(http/|runtime/|database\\.ts)|shared/api/operations\\.ts)",
        ),
        forbid(
            "reading-uses-only-reader-inputs",
            "^src/shared/reading/",
            "^src/shared/api/(inputs|operations)\\.ts$",
        ),
        forbid(
            "request-storage-is-independent",
            "^src/server/request-database\\.ts$",
            "^src/server/(migrations|request-limits)\\.ts$",
        ),
        forbid(
            "migrations-do-not-run-request-handlers",
            "^src/server/migrations/",
            "^src/server/request-(database|limits)\\.ts$",
        ),
    ],
    options: {
        tsPreCompilationDeps: true,
        doNotFollow: { path: "node_modules" },
        exclude: { path: "(^|/)node_modules/" },
        includeOnly: "\\.(ts|tsx|js|mjs)$",
    },
};
