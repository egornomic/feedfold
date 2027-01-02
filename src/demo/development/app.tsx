import { useEffect, useState } from "react";
import { App } from "../../client/app/app";
import { api, selectDataMode } from "./api";
import { DATA_MODES, selectedDataMode } from "./modes";
import "./app.css";

// Only the Codex Start link signs in. Reloading after sign-out stays signed out.
if (
    import.meta.env.VITE_FEEDFOLD_CODEX === "true" &&
    location.search === "?start"
) {
    await api.login("demo", "demo");
    history.replaceState(history.state, "", "/");
}

export function StressApp() {
    const [mode, setMode] = useState(selectedDataMode);
    useEffect(() => {
        const restore = () => {
            const next = selectedDataMode();
            if (next === mode) {
                return;
            }
            selectDataMode(next);
            setMode(next);
        };
        window.addEventListener("popstate", restore);
        return () => window.removeEventListener("popstate", restore);
    }, [mode]);
    if (!mode) {
        return <App />;
    }
    return (
        <>
            <fieldset
                className="stress-data-switch"
                aria-label="Development test data"
            >
                {DATA_MODES.map((option) => (
                    <button
                        key={option.value}
                        type="button"
                        aria-pressed={mode === option.value}
                        onClick={() => {
                            selectDataMode(option.value);
                            setMode(option.value);
                        }}
                    >
                        {option.label}
                    </button>
                ))}
            </fieldset>
            <App key={mode} />
        </>
    );
}
