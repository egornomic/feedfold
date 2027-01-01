import { parentPort, workerData } from "node:worker_threads";
import Sqlite from "better-sqlite3";

const { file, feedId } = workerData;
const connection = new Sqlite(file);
const source = connection.prepare("SELECT source_id FROM feeds WHERE id = ?").pluck().get(feedId);
const channel = connection.prepare("UPDATE feed_sources SET title = ? WHERE id = ?");
const report = connection.prepare(
  "UPDATE source_entries SET position = 1 - position WHERE source_id = ?",
);
const publish = connection.transaction((name: string) => {
  channel.run(name, source);
  report.run(source);
});
let evening = false;
const timer = setInterval(() => {
  evening = !evening;
  publish(evening ? "Evening" : "Morning");
}, 1);
parentPort?.once("message", () => {
  clearInterval(timer);
  connection.close();
});
parentPort?.postMessage("ready");
