import type Sqlite from "better-sqlite3";
import { writeTransaction } from "../../sqlite.js";

export interface NewPasskey {
    id: string;
    name: string;
    publicKey: Buffer;
    counter: number;
    deviceType: string;
    backedUp: boolean;
    transports: string[];
    createdAt: string;
    lastUsedAt: string | null;
}

export interface StoredPasskey extends NewPasskey {
    userId: number;
    username: string;
}

export interface StoredAuthChallenge {
    idHash: string;
    challenge: string;
    kind:
        | "passkey-registration"
        | "passkey-authentication"
        | "step-up-authentication";
    userId: number | null;
    sessionHash: string | null;
    operationIdHash: string | null;
    origin: string;
    rpId: string;
    expiresAt: string;
}

type PasskeyRow = Omit<StoredPasskey, "backedUp" | "transports"> & {
    backedUp: number;
    transportsJson: string;
};

const selectPasskey = `SELECT passkeys.id, passkeys.name, passkeys.user_id AS userId, users.username,
       passkeys.public_key AS publicKey, passkeys.counter, passkeys.device_type AS deviceType,
       passkeys.backed_up AS backedUp, passkeys.transports_json AS transportsJson,
       passkeys.created_at AS createdAt, passkeys.last_used_at AS lastUsedAt
    FROM passkeys JOIN users ON users.id = passkeys.user_id`;

function passkeyFromRow({
    backedUp,
    transportsJson,
    ...passkey
}: PasskeyRow): StoredPasskey {
    return {
        ...passkey,
        backedUp: backedUp === 1,
        transports: JSON.parse(transportsJson) as string[],
    };
}

export class PasskeyRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    list(userId: number): StoredPasskey[] {
        return this.sqlite
            .prepare<[number], PasskeyRow>(
                `${selectPasskey} WHERE passkeys.user_id = ? ORDER BY passkeys.created_at DESC`,
            )
            .all(userId)
            .map(passkeyFromRow);
    }

    find(id: string): StoredPasskey | null {
        const row = this.sqlite
            .prepare<[string], PasskeyRow>(
                `${selectPasskey} WHERE passkeys.id = ? AND users.enabled = 1`,
            )
            .get(id);
        return row ? passkeyFromRow(row) : null;
    }

    exists(id: string): boolean {
        return !!this.sqlite
            .prepare("SELECT 1 FROM passkeys WHERE id = ?")
            .get(id);
    }

    insert(userId: number, passkey: NewPasskey): void {
        this.sqlite
            .prepare(
                `INSERT INTO passkeys (
           id, name, user_id, public_key, counter, device_type, backed_up, transports_json,
           created_at, last_used_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                passkey.id,
                passkey.name,
                userId,
                passkey.publicKey,
                passkey.counter,
                passkey.deviceType,
                passkey.backedUp ? 1 : 0,
                JSON.stringify(passkey.transports),
                passkey.createdAt,
                passkey.lastUsedAt,
            );
    }

    rename(userId: number, id: string, name: string): boolean {
        return (
            this.sqlite
                .prepare(
                    "UPDATE passkeys SET name = ? WHERE user_id = ? AND id = ?",
                )
                .run(name, userId, id).changes > 0
        );
    }

    recordUse(
        id: string,
        counter: number,
        deviceType: string,
        backedUp: boolean,
        at: string,
    ): void {
        this.sqlite
            .prepare(
                `UPDATE passkeys SET counter = ?, device_type = ?, backed_up = ?, last_used_at = ?
         WHERE id = ?`,
            )
            .run(counter, deviceType, backedUp ? 1 : 0, at, id);
    }

    delete(
        userId: number,
        id: string,
    ): "deleted" | "missing" | "last-sign-in-method" {
        return writeTransaction(this.sqlite, () => {
            const passkey = this.sqlite
                .prepare("SELECT 1 FROM passkeys WHERE user_id = ? AND id = ?")
                .get(userId, id);
            if (!passkey) {
                return "missing" as const;
            }
            const otherSignInMethods = this.sqlite
                .prepare(
                    `SELECT (SELECT has_password FROM users WHERE id = ?)
                + (SELECT COUNT(*) FROM passkeys WHERE user_id = ? AND id <> ?)`,
                )
                .pluck()
                .get(userId, userId, id) as number;
            if (otherSignInMethods === 0) {
                return "last-sign-in-method" as const;
            }
            this.sqlite
                .prepare("DELETE FROM passkeys WHERE user_id = ? AND id = ?")
                .run(userId, id);
            return "deleted" as const;
        });
    }

    storeChallenge(challenge: StoredAuthChallenge): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare("DELETE FROM auth_challenges WHERE expires_at <= ?")
                .run(new Date().toISOString());
            this.sqlite
                .prepare(
                    `INSERT INTO auth_challenges (
             id_hash, challenge, kind, user_id, session_hash, operation_id_hash,
             origin, rp_id, expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    challenge.idHash,
                    challenge.challenge,
                    challenge.kind,
                    challenge.userId,
                    challenge.sessionHash,
                    challenge.operationIdHash,
                    challenge.origin,
                    challenge.rpId,
                    challenge.expiresAt,
                );
        });
    }

    consumeChallenge(
        idHash: string,
        kind: StoredAuthChallenge["kind"],
        at: string,
    ): StoredAuthChallenge | null {
        return writeTransaction(this.sqlite, () => {
            const row = this.sqlite
                .prepare(
                    `SELECT id_hash AS idHash, challenge, kind, user_id AS userId,
                  session_hash AS sessionHash, operation_id_hash AS operationIdHash,
                  origin, rp_id AS rpId, expires_at AS expiresAt
           FROM auth_challenges WHERE id_hash = ? AND kind = ? AND expires_at > ?`,
                )
                .get(idHash, kind, at) as StoredAuthChallenge | undefined;
            this.sqlite
                .prepare("DELETE FROM auth_challenges WHERE id_hash = ?")
                .run(idHash);
            return row ?? null;
        });
    }
}
