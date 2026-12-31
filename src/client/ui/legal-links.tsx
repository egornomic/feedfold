import { appUrl } from "../platform/app-url.js";
import "./legal-links.css";

export function LegalLinks() {
    return (
        <nav className="legal-links" aria-label="Legal">
            <a href={appUrl("/privacy")}>privacy</a>
            <a href={appUrl("/terms")}>terms</a>
        </nav>
    );
}
