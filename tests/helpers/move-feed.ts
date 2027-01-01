import { parentPort, workerData } from "node:worker_threads";
import Sqlite from "better-sqlite3";

// Commit moves on a separate connection while the other server handles requests.
const { file, folders, feedId } = workerData;
const connection = new Sqlite(file);
const move = connection.prepare("UPDATE feeds SET folder_id = ? WHERE id = ?");
let location = 0;
const timer = setInterval(() => {
  location = 1 - location;
  move.run(folders[location], feedId);
}, 1);
parentPort?.once("message", () => {
  clearInterval(timer);
  connection.close();
});
parentPort?.postMessage("ready");
