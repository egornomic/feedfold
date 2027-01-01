import type Sqlite from "better-sqlite3";

// Limit the library to its current pages until the reader frees up space.
export function limitStorage(sqlite: Sqlite.Database) {
  sqlite.exec("VACUUM");
  const pages = Number(sqlite.pragma("page_count", { simple: true }));
  sqlite.pragma(`max_page_count = ${pages}`);
  return () => sqlite.pragma(`max_page_count = ${pages + 256}`);
}
