import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/client/fonts/plex.css";
import "../../src/client/styles/base.css";
import "../../src/client/features/auth/authentication.css";
import { assert } from "../../src/shared/assert";
import { Compact } from "./compact";
import type { Subscription } from "./feeds";
import { Headlines } from "./headlines";
import { Peek } from "./peek";
import { Picker } from "./picker";
import { Setup } from "./setup";
import "./onboarding.css";

const variants = { Compact, Headlines, Peek };
const names = Object.keys(variants);
const requested = Number(new URL(location.href).searchParams.get("v")) - 1;
const client = new QueryClient();

function Prototype() {
    const [current, setCurrent] = useState(names[requested] ? requested : 0);
    const [run, setRun] = useState(0);
    const [feeds, setFeeds] = useState<Subscription[]>([]);
    function replay() {
        setFeeds([]);
        setRun((n) => n + 1);
    }
    function select(index: number) {
        const url = new URL(location.href);
        url.searchParams.set("v", String(index + 1));
        history.replaceState(null, "", url);
        setCurrent(index);
    }
    return (
        <>
            <QueryClientProvider client={client}>
                <div className="stage" key={run}>
                    <Setup
                        key={current}
                        feeds={feeds}
                        setFeeds={setFeeds}
                        Variant={Object.values(variants)[current] ?? Compact}
                    />
                </div>
            </QueryClientProvider>
            <Picker
                names={names}
                current={current}
                select={select}
                replay={replay}
            />
        </>
    );
}

const root = document.getElementById("root");
assert(root, "Missing prototype mount");
createRoot(root).render(<Prototype />);
