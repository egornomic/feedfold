import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aroundEach, beforeEach, type TestContext } from "vitest";

// Helpers can acquire a server or database after several awaits. The global
// Vitest hook follows the most recently started test when tests run together.
const owner = new AsyncLocalStorage<TestContext>();
aroundEach((run, context) => owner.run(context, run));

export function currentTest() {
  return owner.getStore();
}

export function afterTest(close: () => void | PromiseLike<void>) {
  const test = currentTest();
  if (!test) throw new Error("Open test resources inside a test");
  test.onTestFinished(close);
}

export function temporaryPath(filename = "feedfold.db") {
  const directory = mkdtempSync(join(tmpdir(), "feedfold-test-"));
  afterTest(() => rm(directory, { recursive: true, force: true }));
  return join(directory, filename);
}

// A browser scenario and its helpers use the same test's library, even when
// another scenario starts while the browser is waiting for a response.
export function testFixture<T extends object>(prepare: (test: TestContext) => Promise<T>) {
  const values = new WeakMap<TestContext, T>();
  beforeEach(async (test) => {
    values.set(test, await prepare(test));
  }, 30_000);
  return () => {
    const test = currentTest();
    const value = test && values.get(test);
    assert(value, "Use the fixture inside a test");
    return value;
  };
}
