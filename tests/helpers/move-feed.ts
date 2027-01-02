import { parentPort, workerData } from "node:worker_threads";
import Sqlite from "better-sqlite3";

// Commit moves on a separate connection while the other server handles requests.
const { file, folders, feedId } = workerData;
const connection = new Sqlite(file);
const move = connection.prepare("UPDATE feeds SET folder_id = ? WHERE id = ?");
const rename = connection.prepare(
  "UPDATE folders SET name = CASE WHEN id = ? THEN 'Current' ELSE 'Archive' END WHERE id IN (?, ?)",
);
const reorganize = connection.transaction((folderId: number) => {
  rename.run(folderId, ...folders);
  move.run(folderId, feedId);
});
let location = 0;
const timer = setInterval(() => {
  location = 1 - location;
  reorganize(folders[location]);
}, 1);
parentPort?.once("message", () => {
  clearInterval(timer);
  connection.close();
});
parentPort?.postMessage("ready");
