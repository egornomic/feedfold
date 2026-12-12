import { argon2, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(argon2);
const cost = { memory: 19_456, parallelism: 1, passes: 2 };
const prefix = `$argon2id$v=19$m=${cost.memory},p=${cost.parallelism},t=${cost.passes}$`;

function encode(value: Buffer) {
    return value.toString("base64").replace(/=+$/, "");
}

export async function hashPassword(message: string): Promise<string> {
    const nonce = randomBytes(16);
    const digest = await derive("argon2id", {
        ...cost,
        message,
        nonce,
        tagLength: 32,
    });
    return `${prefix}${encode(nonce)}$${encode(digest)}`;
}

export function needsRehash(stored: string) {
    return !stored.startsWith(prefix);
}

export async function verifyPassword(
    message: string,
    stored: string,
): Promise<boolean> {
    if (stored.startsWith("scrypt$")) {
        const [, salt, digest] = stored.split("$");
        if (!salt || !digest) {
            return false;
        }
        const expected = Buffer.from(digest, "base64url");
        return timingSafeEqual(
            scryptSync(
                message,
                Buffer.from(salt, "base64url"),
                expected.length,
            ),
            expected,
        );
    }
    const match =
        /^\$argon2id\$v=19\$m=(\d+),p=(\d+),t=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(
            stored,
        );
    if (!match) {
        return false;
    }
    const [, memory, parallelism, passes, salt = "", digest = ""] = match;
    const expected = Buffer.from(digest, "base64");
    try {
        const actual = await derive("argon2id", {
            message,
            nonce: Buffer.from(salt, "base64"),
            memory: Number(memory),
            parallelism: Number(parallelism),
            passes: Number(passes),
            tagLength: expected.length,
        });
        return timingSafeEqual(actual, expected);
    } catch {
        return false;
    }
}
