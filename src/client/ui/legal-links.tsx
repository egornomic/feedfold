import { appUrl } from "../api/api-contract.js";
import { onEntryLinkClick } from "../features/landing/entry-motion";
import "./legal-links.css";

export function LegalLinks() {
    return (
        <nav className="legal-links" aria-label="Legal">
            <a href={appUrl("/privacy")} onClick={onEntryLinkClick}>
                privacy
            </a>
            <a href={appUrl("/terms")} onClick={onEntryLinkClick}>
                terms
            </a>
        </nav>
    );
}
