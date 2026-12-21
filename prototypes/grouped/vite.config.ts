import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Only this demo server mounts the alternative list and extends the view switcher.
export default defineConfig({
    base: "/prototypes/grouped/",
    define: { "import.meta.env.VITE_FEEDFOLD_DEMO": "true" },
    resolve: {
        alias: [
            {
                find: /^(?:\.\/|(?:\.\.\/)+)api\/api(?:\.js)?$/,
                replacement: resolve("src/demo/api.ts"),
            },
        ],
    },
    plugins: [
        {
            name: "grouped-demo",
            enforce: "pre",
            transform(code, id) {
                if (id.endsWith("/src/demo/stress-app.tsx")) {
                    return 'export { App as StressApp } from "../client/app/app";';
                }
                if (id.endsWith("/src/client/app/route.ts")) {
                    return code.replaceAll('"data"', '"v"');
                }
                if (id.endsWith("/src/client/app/app-shell.tsx")) {
                    return code.replace(
                        '"../features/reader/article-queue"',
                        '"/prototypes/grouped/queue"',
                    );
                }
                if (id.endsWith("/reader/reader-workspace.tsx")) {
                    return code
                        .replace(
                            '"./views/article-list"',
                            '"/prototypes/grouped/list"',
                        )
                        .replace(
                            "<ArticleList\n",
                            "<ArticleList selectScope={selectScope}\n",
                        );
                }
                if (id.endsWith("/reader/reader-toolbar.tsx")) {
                    return (
                        'import { usePreviewMode, GroupedButton } from "/prototypes/grouped/mode";\n' +
                        code
                            .replace("    mode,", "    mode: originalMode,")
                            .replace(
                                "    onModeChange,",
                                "    onModeChange: changeMode,",
                            )
                            .replace(
                                "const navOpen =",
                                "const { mode, onModeChange } = usePreviewMode(originalMode, changeMode); const navOpen =",
                            )
                            .replace(
                                /(<fieldset className="view-switcher">[\s\S]*?)<\/fieldset>/,
                                "$1<GroupedButton mode={mode} onModeChange={onModeChange} /></fieldset>",
                            )
                            .replace(
                                '["magazine", "expanded"]',
                                '["magazine", "expanded", "grouped"]',
                            )
                            .replace(
                                '? "Magazine" : "Expanded"',
                                '? "Magazine" : view === "expanded" ? "Expanded" : "Grouped"',
                            )
                    );
                }
                return null;
            },
        },
        react(),
    ],
    server: { host: "127.0.0.1", port: 52947, strictPort: true },
});
