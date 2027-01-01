import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Sqlite from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { migrateDatabase } from "../../src/server/migrations.js";

const paths: string[] = [];
afterEach(() => {
  for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "feedfold-owner-"));
  paths.push(directory);
  const path = join(directory, "feedfold.db");
  return {
    path,
    run: (...args: string[]) =>
      execFileSync(
        process.execPath,
        ["--import", "tsx", "src/server/manage-accounts.ts", ...args],
        {
          env: { ...process.env, DATABASE_PATH: path },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      ),
  };
}

describe("server account management", () => {
  it("provisions an owner with a working password once and grants unlimited invitations", async () => {
    const { path, run } = fixture();
    const output = run("create-owner", "owner");
    const password = output.match(/Password: (\S+)/)?.[1];
    expect(password).toBeDefined();
    const database = new AppDatabase(path);
    try {
      const auth = new AuthService(database.auth, 20, {
        registrationMode: "invite",
        maxAccounts: 100,
      });
      const login = await auth.login("owner", password ?? "");
      expect(login).not.toBeNull();
      expect(auth.invitations.overview(login?.user.id ?? 0)).toMatchObject({
        allowance: { kind: "unlimited" },
      });
      expect(() => run("create-owner", "second-owner")).toThrow();
      expect(database.auth.findEnabledUser("second-owner")).toBeNull();
    } finally {
      database.close();
    }
  });

  it("allows owner setup to be retried if the server could not grant invitations", () => {
    const { path, run } = fixture();
    const database = new AppDatabase(path);
    try {
      database.connection.exec(`CREATE TRIGGER deny_owner BEFORE UPDATE OF unlimited_invites ON users
        WHEN NEW.unlimited_invites = 1 BEGIN SELECT RAISE(ABORT,'Owner update failed'); END;`);
      expect(() => run("create-owner", "first")).toThrow();
      expect(run("list")).not.toContain("first");
      database.connection.exec("DROP TRIGGER deny_owner");
      run("create-owner", "first");
      expect(run("list")).toContain("first");
    } finally {
      database.close();
    }
  });

  it("assigns the owner by stable ID without interrupting active feed refreshes", async () => {
    const { path, run } = fixture();
    const previous = new Sqlite(path);
    try {
      migrateDatabase(previous, 68);
      previous.exec("UPDATE users SET username = 'active-reader', enabled = 1 WHERE id = 1");
      expect(run("list")).toContain("active-reader");
      const accountId = previous
        .prepare<[], string>("SELECT public_id FROM users WHERE id=1")
        .pluck()
        .get();
      if (!accountId) throw new Error("Missing account");
      run("set-owner", accountId);
      expect(previous.prepare("SELECT max(version) FROM migrations").pluck().get()).toBe(68);
    } finally {
      previous.close();
    }
    const database = new AppDatabase(path);
    try {
      const setup = new AuthService(database.auth, 20, { maxAccounts: 2 });
      const first = database.auth.findEnabledUser("active-reader");
      const second = await setup.register("second", "reader-password");
      if (!first || !second) throw new Error("Account setup failed");
      const feed = database.feeds.createFeed(first.id, {
        title: "Reader feed",
        feedUrl: "https://example.test/feed.xml",
      });
      database.sources.claimRefresh(database.sources.sourceIdForFeed(feed.id));
      expect(run("list")).toContain(first.publicId);
      run("set-owner", second.user.publicId);
      expect(setup.invitations.overview(first.id).allowance.kind).toBe("limited");
      expect(setup.invitations.overview(second.user.id).allowance.kind).toBe("unlimited");
      expect(() => run("set-owner", "missing-account")).toThrow();
      expect(setup.invitations.overview(second.user.id).allowance.kind).toBe("unlimited");
      expect(database.feeds.getFeed(first.id, feed.id)?.refreshing).toBe(true);
    } finally {
      database.close();
    }
  });
});
