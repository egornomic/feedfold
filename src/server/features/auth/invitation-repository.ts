import type Sqlite from "better-sqlite3";
import { INVITE_EXPIRATION_MS } from "../../../shared/auth.js";
import type {
    InvitationAllowance,
    InvitationSummary,
} from "../../../shared/types.js";

type CreateInvitationResult =
    | { status: "created"; number: number }
    | { status: "code-conflict" }
    | { status: "account-unavailable" }
    | { status: "allowance-used" }
    | { status: "active-invite" }
    | { status: "replacement-unavailable" };

export class InvitationRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}
    available(inviteHash: string | null, at: string): boolean {
        return Boolean(
            this.sqlite
                .prepare(
                    "SELECT 1 FROM invitations WHERE code_hash = ? AND " +
                        "redeemed_at IS NULL AND revoked_at IS NULL AND " +
                        "expires_at > ?",
                )
                .get(inviteHash, at),
        );
    }

    redeem(hash: string | null, recipientId: string): void {
        if (!hash) {
            return;
        }
        this.sqlite
            .prepare(
                "UPDATE invitations SET redeemed_at = ?, recipient_id = ? WHERE code_hash = ?",
            )
            .run(new Date().toISOString(), recipientId, hash);
        this.sqlite
            .prepare(`UPDATE users SET invitation_used = 1
        WHERE public_id = (SELECT creator_id FROM invitations WHERE code_hash = ?)`)
            .run(hash);
    }

    allowance(userId: number): {
        publicId: string;
        allowance: InvitationAllowance;
    } | null {
        const user = this.sqlite
            .prepare(
                "SELECT public_id AS publicId, unlimited_invites AS " +
                    "unlimited, invitation_used AS used FROM users WHERE id = " +
                    "? AND enabled = 1",
            )
            .get(userId) as
            | { publicId: string; unlimited: number; used: number }
            | undefined;
        if (!user) {
            return null;
        }
        return {
            publicId: user.publicId,
            allowance: user.unlimited
                ? { kind: "unlimited" }
                : { kind: "limited", remaining: user.used ? 0 : 1 },
        };
    }

    list(publicId: string): InvitationSummary[] {
        return this.sqlite
            .prepare(`SELECT id, number, created_at AS createdAt, expires_at AS expiresAt,
      revoked_at AS revokedAt, redeemed_at AS redeemedAt
      FROM invitations WHERE creator_id = ? ORDER BY number DESC`)
            .all(publicId) as InvitationSummary[];
    }

    create(
        userId: number,
        id: string,
        hash: string,
        replaceId?: string,
    ): CreateInvitationResult {
        return this.sqlite
            .transaction((): CreateInvitationResult => {
                const access = this.allowance(userId);
                if (!access) {
                    return { status: "account-unavailable" };
                }
                const { publicId, allowance } = access;
                if (allowance.kind === "limited" && allowance.remaining === 0) {
                    return { status: "allowance-used" };
                }
                if (
                    this.sqlite
                        .prepare(
                            "SELECT 1 FROM invitations WHERE code_hash = ?",
                        )
                        .get(hash)
                ) {
                    return { status: "code-conflict" };
                }
                const at = new Date().toISOString();
                if (replaceId && !this.revokeForCreator(publicId, replaceId)) {
                    return { status: "replacement-unavailable" };
                }
                if (
                    allowance.kind === "limited" &&
                    this.sqlite
                        .prepare(`SELECT 1 FROM invitations WHERE creator_id = ?
        AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
                        .get(publicId, at)
                ) {
                    return { status: "active-invite" };
                }
                const number = this.sqlite
                    .prepare(
                        "SELECT COALESCE(MAX(number), 0) + 1 FROM invitations WHERE creator_id = ?",
                    )
                    .pluck()
                    .get(publicId) as number;
                this.sqlite
                    .prepare(`INSERT INTO invitations
                        (id, number, code_hash, creator_id, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
                    .run(
                        id,
                        number,
                        hash,
                        publicId,
                        at,
                        new Date(
                            Date.now() + INVITE_EXPIRATION_MS,
                        ).toISOString(),
                    );
                return { status: "created", number };
            })
            .immediate();
    }

    private revokeForCreator(publicId: string, id: string): boolean {
        return (
            this.sqlite
                .prepare(`UPDATE invitations SET revoked_at = ? WHERE id = ? AND creator_id = ?
      AND redeemed_at IS NULL AND revoked_at IS NULL`)
                .run(new Date().toISOString(), id, publicId).changes > 0
        );
    }

    revoke(userId: number, id: string): boolean {
        const access = this.allowance(userId);
        return access ? this.revokeForCreator(access.publicId, id) : false;
    }

    pruneHistory(at = new Date()): void {
        // Purge one hour before the 30-day boundary so hourly maintenance stays within it.
        const cutoff = new Date(
            at.getTime() - (30 * 24 - 1) * 60 * 60 * 1_000,
        ).toISOString();
        this.sqlite
            .prepare(`DELETE FROM invitations
        WHERE (revoked_at IS NOT NULL AND revoked_at <= ?)
           OR (redeemed_at IS NULL AND expires_at <= ?)`)
            .run(cutoff, cutoff);
    }

    deleteForUser(userId: number) {
        this.sqlite
            .prepare(`DELETE FROM invitations WHERE creator_id =
        (SELECT public_id FROM users WHERE id = ?) OR recipient_id =
        (SELECT public_id FROM users WHERE id = ?)`)
            .run(userId, userId);
    }
}
export function setInvitationOwner(
    sqlite: Sqlite.Database,
    publicId: string,
): void {
    sqlite
        .transaction(() => {
            if (
                !sqlite
                    .prepare(
                        "SELECT 1 FROM users WHERE public_id = ? AND enabled = 1",
                    )
                    .get(publicId)
            ) {
                throw new Error("No active account has that public ID.");
            }
            sqlite
                .prepare("UPDATE users SET unlimited_invites = (public_id = ?)")
                .run(publicId);
        })
        .immediate();
}
