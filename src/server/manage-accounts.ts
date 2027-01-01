import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Sqlite from "better-sqlite3";
import { isValidUsername } from "../shared/auth.js";
import { DEFAULT_FEED_POLL_INTERVAL_MINUTES } from "../shared/reading-options.js";

import { setInvitationOwner } from "./features/auth/invitation-repository.js";
import { hashPassword } from "./features/auth/password.js";
import { accountCounts, createUser } from "./features/auth/users.js";
import { now, writeTransaction } from "./sqlite.js";

const USAGE =
    "Usage: node dist/server/manage-accounts.js list | set-owner " +
    "<public-account-id> | create-owner <username>";

type AccountCommand =
    | { name: "list" }
    | { name: "set-owner"; publicId: string }
    | { name: "create-owner"; username: string };

function parseCommand(args: string[]): AccountCommand {
    const [name, value, ...extra] = args;
    if (extra.length > 0) {
        throw new Error(USAGE);
    }
    if (name === "list" && value === undefined) {
        return { name };
    }
    if (name === "set-owner" && value) {
        return { name, publicId: value };
    }
    if (name === "create-owner" && value) {
        return { name, username: value.trim() };
    }
    throw new Error(USAGE);
}

function requireEmptyServer(connection: Sqlite.Database) {
    if (accountCounts(connection).active > 0) {
        throw new Error(
            "Owner setup requires an empty server. Use list and set-owner for an existing account.",
        );
    }
}

async function createOwner(
    connection: Sqlite.Database,
    username: string,
): Promise<void> {
    if (!isValidUsername(username)) {
        throw new Error(
            "Use a username of 3–32 letters, numbers, dots, hyphens, or " +
                "underscores; start and end with a letter or number.",
        );
    }
    const usersTableExists = connection
        .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'",
        )
        .get();
    if (usersTableExists) {
        requireEmptyServer(connection);
    }

    const { initializeDatabase } = await import("./migrations.js");
    initializeDatabase(connection);
    const password = randomBytes(24).toString("base64url");
    const passwordHash = await hashPassword(password);
    writeTransaction(connection, () => {
        // A regular signup or another owner command may have finished during hashing.
        requireEmptyServer(connection);
        const user = createUser(connection, {
            username,
            passwordHash,
            hasPassword: true,
            pollIntervalMinutes: DEFAULT_FEED_POLL_INTERVAL_MINUTES,
            at: now(),
        });
        setInvitationOwner(connection, user.publicId);
    });
    console.log(
        `Owner created: ${username}` +
            "\nPassword: " +
            `${password}` +
            "\nSign in and add a passkey or change this password in " +
            "Account settings.",
    );
}

try {
    const command = parseCommand(process.argv.slice(2));
    const databasePath = resolve(
        process.env.DATABASE_PATH ?? "./data/feedfold.db",
    );
    if (command.name === "create-owner") {
        mkdirSync(dirname(databasePath), { recursive: true });
    }
    const connection = new Sqlite(databasePath, {
        readonly: command.name === "list",
        fileMustExist: command.name !== "create-owner",
    });
    connection.pragma("busy_timeout = 5000");
    connection.pragma("foreign_keys = ON");
    try {
        switch (command.name) {
            case "list":
                console.table(
                    connection
                        .prepare(
                            "SELECT public_id AS id, username, " +
                                "unlimited_invites AS owner FROM users WHERE " +
                                "enabled = 1",
                        )
                        .all(),
                );
                break;
            case "set-owner":
                setInvitationOwner(connection, command.publicId);
                console.log("The selected account is now the invite owner.");
                break;
            case "create-owner":
                await createOwner(connection, command.username);
                break;
        }
    } finally {
        connection.close();
    }
} catch (error) {
    console.error(
        error instanceof Error ? error.message : "Account management failed.",
    );
    process.exitCode = 1;
}
