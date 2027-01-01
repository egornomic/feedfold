import { parentPort, workerData } from "node:worker_threads";
import Sqlite from "better-sqlite3";

// Keep the read-state update open long enough for the other device to try to save.
const { file, articleId } = workerData;
const connection = new Sqlite(file);
connection.exec("BEGIN IMMEDIATE");
connection
  .prepare(
    "UPDATE library_articles SET is_read = 1, read_at = ? WHERE user_id = 1 AND article_id = ?",
  )
  .run(new Date().toISOString(), articleId);
parentPort?.postMessage("marked read");
setTimeout(() => {
  connection.exec("COMMIT");
  connection.close();
}, 200);
