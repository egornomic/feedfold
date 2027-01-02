import type { ArticleStateInput } from "../../shared/api/reading-inputs.js";
import type { SessionResponse } from "../../shared/auth.js";
import { appUrl } from "../platform/app-url.js";
import type { ReaderDataInvalidation } from "./api-contract.js";

const VERSION_CHECK_INTERVAL_MS = 2_000;
const STREAM_RECONNECT_DELAY_MS = 5_000;

export function subscribeToReader(
    tabId: string,
    session: SessionResponse,
    listener: (reason: ReaderDataInvalidation) => void,
) {
    // EventSource cannot send the account header used by other requests.
    const query = new URLSearchParams({
        reader: tabId,
        account: session.user.id,
    });
    let version = session.readerVersion;
    let connectedBefore = false;
    let events: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function checkVersion(event: MessageEvent<string>) {
        // Only reconcile startup when the library changed between checking
        // the session and subscribing. Idle tabs need no further downloads.
        if (version !== event.data) {
            listener(connectedBefore ? "change" : "connected");
        }
        connectedBefore = true;
        version = event.data;
    }

    function connect() {
        events = new EventSource(appUrl(`/api/refresh/events?${query}`), {
            withCredentials: true,
        });
        events.addEventListener("connected", checkVersion);
        events.addEventListener("version", (event) => {
            // Extra tabs get a snapshot until a live connection is free.
            events.close();
            retry = setTimeout(connect, VERSION_CHECK_INTERVAL_MS);
            checkVersion(event);
        });
        events.addEventListener("message", () => listener("change"));
        events.addEventListener("article", (event) => {
            listener(JSON.parse(event.data) as ArticleStateInput);
        });
        events.addEventListener("error", () => {
            version = undefined;
            listener("change");
            // EventSource retries lost connections, but stops on an HTTP error.
            if (events.readyState === EventSource.CLOSED) {
                retry = setTimeout(connect, STREAM_RECONNECT_DELAY_MS);
            }
        });
    }
    connect();
    return () => {
        clearTimeout(retry);
        events.close();
    };
}
