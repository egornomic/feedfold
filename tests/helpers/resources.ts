import { AsyncLocalStorage } from "node:async_hooks";
import { aroundEach, type TestContext } from "vitest";

// Helpers can acquire a server or database after several awaits. The global
// Vitest hook follows the most recently started test when tests run together.
const owner = new AsyncLocalStorage<TestContext>();
aroundEach((run, context) => owner.run(context, run));

export function afterTest(close: () => void | PromiseLike<void>) {
  const test = owner.getStore();
  if (!test) throw new Error("Open test resources inside a test");
  test.onTestFinished(close);
}
