import { randomBytes } from "node:crypto";
import {
    INVITE_CODE_ALPHABET,
    INVITE_CODE_LENGTH,
    normalizeInviteCode,
} from "../../../shared/auth.js";
import type { InvitationOverview } from "../../../shared/types.js";
import { OperationForbiddenError } from "../../errors.js";
import type { InvitationRepository } from "./invitation-repository.js";

export class Invitations {
    constructor(
        private readonly repository: InvitationRepository,
        private readonly enabled: boolean,
        private readonly hashInvitation: (code: string) => string,
    ) {}
    private assertEnabled() {
        if (!this.enabled) {
            throw new OperationForbiddenError(
                "Invites are not enabled on this server.",
            );
        }
    }
    hashCode(code?: string): string | null {
        const normalized = normalizeInviteCode(code);
        return normalized ? this.hashInvitation(normalized) : null;
    }

    overview(userId: number): InvitationOverview {
        const access = this.repository.allowance(userId);
        if (!access) {
            throw new OperationForbiddenError("Sign in to continue.");
        }
        return {
            enabled: this.enabled,
            allowance: access.allowance,
            invitations: this.enabled
                ? this.repository.list(access.publicId)
                : [],
        };
    }

    create(userId: number, replaceId?: string) {
        this.assertEnabled();
        while (true) {
            const code = [...randomBytes(INVITE_CODE_LENGTH)]
                .map((byte) => INVITE_CODE_ALPHABET[byte & 31])
                .join("");
            const id = randomBytes(16).toString("hex");
            const result = this.repository.create(
                userId,
                id,
                this.hashInvitation(code),
                replaceId,
            );
            if (result.status === "created") {
                return { id, number: result.number, code };
            }
            if (result.status === "code-conflict") {
                continue;
            }
            if (result.status === "allowance-used") {
                throw new OperationForbiddenError(
                    "You have already used your invite.",
                );
            }
            if (result.status === "active-invite") {
                throw new OperationForbiddenError(
                    "Replace or revoke your unused invite before creating another.",
                );
            }
            if (result.status === "replacement-unavailable") {
                throw new OperationForbiddenError(
                    "This invite cannot be replaced. Reload your invites.",
                );
            }
            throw new OperationForbiddenError("Sign in to continue.");
        }
    }

    revoke(userId: number, id: string): void {
        this.assertEnabled();
        if (!this.repository.revoke(userId, id)) {
            throw new OperationForbiddenError(
                "This invite cannot be revoked. Reload your invites.",
            );
        }
    }
}
