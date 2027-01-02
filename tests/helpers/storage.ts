import type Sqlite from "better-sqlite3";
import { AppDatabase } from "../../src/server/database.js";
import { afterTest } from "./resources.js";

export function openTestDatabase(...options: ConstructorParameters<typeof AppDatabase>) {
  const database = new AppDatabase(...options);
  afterTest(() => database.close());
  return database;
}

// Limit the library to its current pages until the reader frees up space.
export function limitStorage(sqlite: Sqlite.Database) {
  sqlite.exec("VACUUM");
  const pages = Number(sqlite.pragma("page_count", { simple: true }));
  sqlite.pragma(`max_page_count = ${pages}`);
  return () => sqlite.pragma(`max_page_count = ${pages + 256}`);
}
