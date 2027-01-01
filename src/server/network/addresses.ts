import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const blockedIpv4Addresses = new BlockList();
for (const [network, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
] as const) {
    blockedIpv4Addresses.addSubnet(network, prefix, "ipv4");
}

const blockedIpv6Addresses = new BlockList();
for (const [network, prefix] of [
    ["::", 128],
    ["::1", 128],
    ["::ffff:0:0", 96],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8],
] as const) {
    blockedIpv6Addresses.addSubnet(network, prefix, "ipv6");
}

type PublicNetworkErrorKind = "inaccessible" | "network";

export class PublicNetworkError extends Error {
    constructor(
        message: string,
        readonly kind: PublicNetworkErrorKind,
    ) {
        super(message);
        this.name = "PublicNetworkError";
    }
}

export interface PinnedAddress {
    address: string;
    family: 4 | 6;
}

export function isBlockedNetworkAddress(address: string): boolean {
    const version = isIP(address);
    if (version === 4) {
        return blockedIpv4Addresses.check(address, "ipv4");
    }
    if (version === 6) {
        return blockedIpv6Addresses.check(address, "ipv6");
    }
    return true;
}

export function publicHostname(hostnameInput: string): string {
    return hostnameInput
        .replace(/^\[|\]$/g, "")
        .toLowerCase()
        .replace(/\.$/, "");
}

export async function resolvePublicAddress(
    hostnameInput: string,
): Promise<PinnedAddress> {
    const hostname = publicHostname(hostnameInput);
    if (
        !hostname ||
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
    ) {
        throw new PublicNetworkError(
            "This page is not public. Use a page that is available on the public internet.",
            "inaccessible",
        );
    }

    let addresses: PinnedAddress[];
    const literalFamily = isIP(hostname);
    if (literalFamily === 4 || literalFamily === 6) {
        addresses = [{ address: hostname, family: literalFamily }];
    } else {
        try {
            addresses = (
                await lookup(hostname, { all: true, verbatim: true })
            ).filter(
                (entry): entry is PinnedAddress =>
                    entry.family === 4 || entry.family === 6,
            );
        } catch {
            throw new PublicNetworkError(
                "Could not find this page's network address. Check the URL and try again.",
                "network",
            );
        }
    }

    if (addresses.length === 0) {
        throw new PublicNetworkError(
            "Could not find this page's network address. Check the URL and try again.",
            "network",
        );
    }
    if (addresses.some(({ address }) => isBlockedNetworkAddress(address))) {
        throw new PublicNetworkError(
            "This page is not public. Use a page that is available on the public internet.",
            "inaccessible",
        );
    }

    return (
        addresses.find(({ family }) => family === 4) ??
        (addresses[0] as PinnedAddress)
    );
}

export function publicHttpUrl(value: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new PublicNetworkError(
            "Enter a valid public page URL.",
            "inaccessible",
        );
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new PublicNetworkError(
            "Enter a public URL that begins with http:// or https://.",
            "inaccessible",
        );
    }
    if (url.username || url.password) {
        throw new PublicNetworkError(
            "Remove the username and password from this URL. feedfold only supports public pages.",
            "inaccessible",
        );
    }
    return url;
}

export type PublicAddressResolver = typeof resolvePublicAddress;
