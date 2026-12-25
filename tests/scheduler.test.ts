import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GRACE_MS,
  Scheduler,
  decideDue,
  nextCronDate,
  previewSchedule,
  validateCronExpression,
} from "../server/scheduler.ts";
import { Store } from "../server/store.ts";
import type { Job } from "../shared/types.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "timetime-scheduler-"));
}

test("nextCronDate honors 5-field cron and IANA timezone", () => {
  const next = nextCronDate("0 9 * * 1-5", "Asia/Shanghai", new Date("2026-12-24T00:00:00.000Z"));
  assert.equal(next.toISOString(), "2026-12-24T01:00:00.000Z");

  const weekend = nextCronDate("0 9 * * 1-5", "Asia/Shanghai", new Date("2026-12-25T01:00:00.000Z"));
  assert.equal(weekend.toISOString(), "2026-12-28T01:00:00.000Z");
});

test("cron validation rejects non-5-field expressions and bad timezones", () => {
  assert.doesNotThrow(() => validateCronExpression("0 9 * * 1-5", "Asia/Shanghai"));
  assert.throws(() => validateCronExpression("0 0 9 * * *", "Asia/Shanghai"), /5 段/);
  assert.throws(() => validateCronExpression("not a cron", "Asia/Shanghai"));
  assert.throws(() => validateCronExpression("0 9 * * *", "Mars/Olympus"), /时区/);
});

test("previewSchedule returns upcoming runs and skips past one-time schedules", () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.deepEqual(previewSchedule({ kind: "once", at: future }), [future]);
  const past = new Date(Date.now() - 60_000).toISOString();
  assert.deepEqual(previewSchedule({ kind: "once", at: past }), []);

  const next = previewSchedule({ kind: "cron", expr: "0 9 * * *", tz: "Asia/Shanghai" }, 3);
  assert.equal(next.length, 3);
  assert.ok(Date.parse(next[0]) > Date.now());
  assert.ok(Date.parse(next[1]) > Date.parse(next[0]));
  assert.ok(Date.parse(next[2]) > Date.parse(next[1]));
});

test("decideDue applies the 60 second grace window", () => {
  const next = 1_000_000;
  assert.equal(decideDue(next - 1, next), "wait");
  assert.equal(decideDue(next, next), "run");
  assert.equal(decideDue(next + GRACE_MS, next), "run");
  assert.equal(decideDue(next + GRACE_MS + 1, next), "missed");
});

test("scheduler marks an enabled one-time job missed on startup instead of running it", () => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    const now = new Date();
    const job: Job = {
      id: "once-missed",
      name: "错过的任务",
      prompt: "should not run",
      schedule: { kind: "once", at: new Date(now.getTime() - 30_000).toISOString() },
      target: { kind: "new", cwd: dir },
      enabled: true,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    store.saveJob(job);

    const scheduler = new Scheduler(store);
    scheduler.start();
    scheduler.stop();

    const updated = new Store(dir).getJob(job.id);
    assert.ok(updated);
    assert.equal(updated?.enabled, false);
    assert.ok(updated?.missedAt);
    assert.equal(scheduler.getNextRunAt(job.id), null);
    assert.equal(store.listRuns().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
