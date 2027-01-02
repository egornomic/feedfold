import { parentPort, workerData } from "node:worker_threads";
import Sqlite from "better-sqlite3";

// A second connection can read the previous version while the change is pending.
const { file, sql, values } = workerData;
const connection = new Sqlite(file);
connection.exec("BEGIN IMMEDIATE");
connection.prepare(sql).run(...values);
parentPort?.postMessage("updated");
setTimeout(() => {
  connection.exec("COMMIT");
  connection.close();
}, 200);
