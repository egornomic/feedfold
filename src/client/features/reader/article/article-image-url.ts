import { appUrl } from "../../../api/api-contract.js";

export function articleImageUrl(value: string): string {
    return value.startsWith("/api/") ? appUrl(value) : value;
}
