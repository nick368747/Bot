"use strict";

const assert = require("node:assert/strict");
const { SerialQueue } = require("../lib/serial-queue.cjs");
const packageJson = require("../package.json");
assert.ok(packageJson.build.files.includes("lib/**/*"), "installer includes the runtime queue module");
assert.ok(packageJson.build.files.includes("app-icon.svg"), "installer includes the tray icon");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  const queue = new SerialQueue(2);
  const order = [];
  let active = 0;
  let maxActive = 0;
  const jobs = [1, 2, 3].map(value => queue.enqueue(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await sleep(10);
    order.push(value);
    active--;
    return value * 2;
  }));
  assert.deepEqual(await Promise.all(jobs), [2, 4, 6]);
  assert.deepEqual(order, [1, 2, 3], "tasks execute in FIFO order");
  assert.equal(maxActive, 1, "only one task executes at a time");

  const bounded = new SerialQueue(1);
  let release;
  const first = bounded.enqueue(() => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  const second = bounded.enqueue(async () => "queued");
  await assert.rejects(bounded.enqueue(async () => "overflow"), /ausgelastet/);
  bounded.clear(new Error("test clear"));
  await assert.rejects(second, /test clear/);
  release("active");
  assert.equal(await first, "active");
  assert.equal(bounded.size, 0);
  console.log("Serial queue tests passed: FIFO, single concurrency, bounded backlog and cancellation.");
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
