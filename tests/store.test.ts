import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";
import type { Job, Run } from "../shared/types.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "timetime-store-"));
}

function makeJob(id = "job-1"): Job {
  return {
    id,
    name: "测试任务",
    prompt: "hello",
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "Asia/Shanghai" },
    target: { kind: "new", cwd: process.cwd() },
    enabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function makeRun(index: number): Run {
  return {
    id: `run-${index}`,
    jobId: "job-1",
    jobName: "测试任务",
    trigger: "manual",
    status: "success",
    startedAt: new Date(1700000000000 + index * 1000).toISOString(),
    endedAt: new Date(1700000000500 + index * 1000).toISOString(),
  };
}

test("store persists jobs and uses atomic writes", () => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    const job = makeJob();
    store.saveJob(job);
    assert.deepEqual(new Store(dir).getJob(job.id), job);
    const files = fs.readdirSync(dir);
    assert.ok(files.includes("db.json"));
    assert.equal(files.some((name) => name.endsWith(".tmp")), false);

    store.deleteJob(job.id);
    assert.equal(new Store(dir).getJob(job.id), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store keeps only the newest 200 runs, newest first", () => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    for (let i = 0; i < 205; i += 1) store.addRun(makeRun(i));
    const runs = new Store(dir).listRuns();
    assert.equal(runs.length, 200);
    assert.equal(runs[0].id, "run-204");
    assert.equal(runs[runs.length - 1].id, "run-5");
    assert.equal(new Store(dir).listRuns("job-1").length, 200);
    assert.equal(new Store(dir).listRuns("other").length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store repairs runs left running by a previous process", () => {
  const dir = makeTempDir();
  try {
    const job = makeJob();
    job.lastRun = { id: "run-stuck", status: "running", at: job.createdAt };
    const stuck: Run = {
      id: "run-stuck",
      jobId: job.id,
      jobName: job.name,
      trigger: "schedule",
      status: "running",
      startedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      path.join(dir, "db.json"),
      JSON.stringify({ version: 1, jobs: [job], runs: [stuck] }, null, 2),
    );

    const store = new Store(dir);
    const runs = store.listRuns();
    assert.equal(runs[0].status, "error");
    assert.equal(runs[0].error, "服务重启中断");
    assert.ok(runs[0].endedAt);
    assert.equal(store.getJob(job.id)?.lastRun?.status, "error");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store throws a clear error for a corrupt data file", () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, "db.json"), "{not json");
    assert.throws(() => new Store(dir), /无法解析数据文件/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
