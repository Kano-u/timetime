import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CronExpressionParser } from "cron-parser";
import type { Job, Run, RunStatus, Schedule } from "../shared/types.ts";
import { publish } from "./events.ts";
import type { Store } from "./store.ts";
import {
  findSessionByPath,
  invalidateCatalog,
} from "./pi/catalog.ts";
import {
  createRunnerForNewSession,
  openRunner,
  releaseRunner,
  type SessionRunner,
} from "./pi/runners.ts";

export const GRACE_MS = 60_000;
const TICK_MS = 5_000;
const OUTPUT_LIMIT = 4_000;

export class JobBusyError extends Error {
  constructor() {
    super("该任务正在运行中");
    this.name = "JobBusyError";
  }
}

export function validateCronExpression(expr: string, tz: string): void {
  const trimmed = expr.trim();
  if (!trimmed) throw new Error("Cron 表达式不能为空");
  if (trimmed.split(/\s+/).length !== 5) {
    throw new Error("Cron 表达式需要 5 段：分 时 日 月 周");
  }
  validateTimezone(tz);
  CronExpressionParser.parse(trimmed, { tz });
}

export function validateTimezone(tz: string): void {
  if (!tz || typeof tz !== "string") throw new Error("缺少时区");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format();
  } catch {
    throw new Error(`无效的时区：${tz}`);
  }
}

export function nextCronDate(expr: string, tz: string, after: Date): Date {
  validateCronExpression(expr, tz);
  const it = CronExpressionParser.parse(expr.trim(), { currentDate: after, tz });
  return it.next().toDate();
}

export function previewSchedule(schedule: Schedule, count = 3): string[] {
  const now = new Date();
  if (schedule.kind === "once") {
    const at = Date.parse(schedule.at);
    if (Number.isNaN(at)) throw new Error("无效的一次性时间");
    return at > now.getTime() ? [new Date(at).toISOString()] : [];
  }
  validateCronExpression(schedule.expr, schedule.tz);
  const it = CronExpressionParser.parse(schedule.expr.trim(), {
    currentDate: now,
    tz: schedule.tz,
  });
  const result: string[] = [];
  for (let i = 0; i < count; i += 1) result.push(it.next().toDate().toISOString());
  return result;
}

export type DueDecision = "wait" | "run" | "missed";

export function decideDue(nowMs: number, nextAtMs: number, graceMs = GRACE_MS): DueDecision {
  if (nowMs < nextAtMs) return "wait";
  if (nowMs - nextAtMs > graceMs) return "missed";
  return "run";
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

function extractAssistantPreview(runner: SessionRunner): string {
  let messages: any[] = [];
  try {
    messages = runner.session.messages as any[];
  } catch {
    return "";
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant") continue;
    let text = "";
    if (typeof msg.content === "string") text = msg.content;
    else if (Array.isArray(msg.content)) {
      text = msg.content
        .filter((b: any) => b && b.type === "text" && typeof b.text === "string")
        .map((b: any) => b.text)
        .join("\n");
    }
    text = text.trim();
    if (!text) continue;
    return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n…（已截断）` : text;
  }
  return "";
}

export class Scheduler {
  private readonly store: Store;
  private timer: NodeJS.Timeout | undefined;
  private started = false;
  private readonly nextRunAt = new Map<string, number>();
  private readonly runningJobs = new Set<string>();
  private readonly activeRuns = new Set<Promise<void>>();

  constructor(store: Store) {
    this.store = store;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.initialize();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private initialize(): void {
    const now = new Date();
    let changed = false;
    for (const job of this.store.listJobs()) {
      if (!job.enabled) continue;
      if (job.schedule.kind === "once") {
        const at = Date.parse(job.schedule.at);
        if (Number.isNaN(at) || at <= now.getTime()) {
          job.enabled = false;
          job.missedAt = now.toISOString();
          job.updatedAt = now.toISOString();
          this.store.saveJob(job);
          changed = true;
          continue;
        }
        this.nextRunAt.set(job.id, at);
      } else {
        this.computeNext(job, now.getTime());
      }
    }
    if (changed) publish({ type: "jobs:changed" });
  }

  /** Recompute the next occurrence after a create/edit/enable. */
  reschedule(jobId: string): void {
    this.nextRunAt.delete(jobId);
    const job = this.store.getJob(jobId);
    if (!job || !job.enabled) return;
    const now = new Date();
    if (job.schedule.kind === "once") {
      const at = Date.parse(job.schedule.at);
      if (Number.isNaN(at)) return;
      if (at <= now.getTime()) {
        job.enabled = false;
        job.missedAt = now.toISOString();
        job.updatedAt = now.toISOString();
        this.store.saveJob(job);
        publish({ type: "jobs:changed" });
        return;
      }
      this.nextRunAt.set(job.id, at);
    } else {
      this.computeNext(job, now.getTime());
    }
  }

  removeJob(jobId: string): void {
    this.nextRunAt.delete(jobId);
  }

  private computeNext(job: Job, nowMs: number): number | undefined {
    if (!job.enabled) {
      this.nextRunAt.delete(job.id);
      return undefined;
    }
    if (job.schedule.kind === "once") {
      const at = Date.parse(job.schedule.at);
      if (Number.isNaN(at) || at <= nowMs) {
        this.nextRunAt.delete(job.id);
        return undefined;
      }
      this.nextRunAt.set(job.id, at);
      return at;
    }
    try {
      const next = nextCronDate(job.schedule.expr, job.schedule.tz, new Date(nowMs)).getTime();
      this.nextRunAt.set(job.id, next);
      return next;
    } catch (err) {
      console.error(`[scheduler] 无法计算任务 ${job.name} 的下一次运行时间:`, formatError(err));
      this.nextRunAt.delete(job.id);
      return undefined;
    }
  }

  getNextRunAt(jobId: string): string | null {
    const next = this.nextRunAt.get(jobId);
    return next === undefined ? null : new Date(next).toISOString();
  }

  getNextGlobal(): string | null {
    let min: number | undefined;
    for (const value of this.nextRunAt.values()) {
      if (min === undefined || value < min) min = value;
    }
    return min === undefined ? null : new Date(min).toISOString();
  }

  isRunning(jobId: string): boolean {
    return this.runningJobs.has(jobId);
  }

  get running(): boolean {
    return this.started;
  }

  tick(now = new Date()): void {
    const nowMs = now.getTime();
    let changed = false;
    for (const job of this.store.listJobs()) {
      if (!job.enabled) {
        this.nextRunAt.delete(job.id);
        continue;
      }
      let next = this.nextRunAt.get(job.id);
      if (next === undefined) next = this.computeNext(job, nowMs);
      if (next === undefined) continue;

      const decision = decideDue(nowMs, next);
      if (decision === "wait") continue;

      if (decision === "missed") {
        if (job.schedule.kind === "once") {
          const updated: Job = {
            ...job,
            enabled: false,
            missedAt: now.toISOString(),
            updatedAt: now.toISOString(),
          };
          this.store.saveJob(updated);
          this.nextRunAt.delete(job.id);
          changed = true;
        } else {
          this.computeNext(job, nowMs);
          changed = true;
        }
        continue;
      }

      const busy = this.runningJobs.has(job.id);
      if (job.schedule.kind === "once") {
        const updated: Job = { ...job, enabled: false, updatedAt: now.toISOString() };
        this.store.saveJob(updated);
        this.nextRunAt.delete(job.id);
        changed = true;
        if (!busy) this.startJobSafe(updated, "schedule");
      } else {
        this.computeNext(job, nowMs);
        changed = true;
        if (!busy) this.startJobSafe(job, "schedule");
      }
    }
    if (changed) publish({ type: "jobs:changed" });
  }

  startManual(jobId: string): Run {
    const job = this.store.getJob(jobId);
    if (!job) throw new Error("任务不存在");
    return this.startJob(job, "manual");
  }

  private startJobSafe(job: Job, trigger: Run["trigger"]): void {
    try {
      this.startJob(job, trigger);
    } catch (err) {
      if (!(err instanceof JobBusyError)) {
        console.error(`[scheduler] 启动任务失败:`, formatError(err));
      }
    }
  }

  private startJob(job: Job, trigger: Run["trigger"]): Run {
    if (this.runningJobs.has(job.id)) throw new JobBusyError();
    this.runningJobs.add(job.id);
    const run: Run = {
      id: crypto.randomUUID(),
      jobId: job.id,
      jobName: job.name,
      trigger,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    this.store.addRun(run);
    publish({ type: "run:changed", run });
    publish({ type: "jobs:changed" });
    const promise = this.executeRun(structuredClone(job), run).catch((err) => {
      console.error(`[scheduler] 运行任务异常:`, formatError(err));
    });
    this.activeRuns.add(promise);
    void promise.finally(() => this.activeRuns.delete(promise));
    return structuredClone(run);
  }

  private async executeRun(job: Job, run: Run): Promise<void> {
    let runner: SessionRunner | undefined;
    let isNewSession = false;
    let status: RunStatus = "error";
    let errorMessage: string | undefined;
    let outputPreview: string | undefined;

    try {
      if (job.target.kind === "existing") {
        const sessionPath = path.resolve(job.target.sessionPath);
        const summary = await findSessionByPath(sessionPath);
        if (!summary || !fs.existsSync(sessionPath)) {
          throw new Error("目标会话不存在，可能已被删除");
        }
        const updated = this.store.updateRun(run.id, {
          sessionId: summary.id,
          sessionPath,
        });
        if (updated) publish({ type: "run:changed", run: updated });
        runner = await openRunner(sessionPath);
      } else {
        const cwd = path.resolve(job.target.cwd);
        let stat: fs.Stats | undefined;
        try {
          stat = fs.statSync(cwd);
        } catch {
          stat = undefined;
        }
        if (!stat || !stat.isDirectory()) {
          throw new Error(`工作目录不存在：${cwd}`);
        }
        runner = await createRunnerForNewSession(cwd, job.name);
        isNewSession = true;
        const updated = this.store.updateRun(run.id, {
          sessionId: runner.sessionId,
          sessionPath: runner.path,
        });
        if (updated) publish({ type: "run:changed", run: updated });
      }

      const outcome = await runner.requestPrompt(job.prompt);
      outputPreview = extractAssistantPreview(runner) || undefined;
      status = outcome.aborted ? "aborted" : "success";
    } catch (err) {
      if (runner && isNewSession && !fs.existsSync(runner.path)) {
        this.store.updateRun(run.id, { sessionId: undefined, sessionPath: undefined });
      }
      errorMessage = formatError(err) || "运行失败";
      status = "error";
    } finally {
      if (runner && isNewSession) {
        releaseRunner(runner.path);
        invalidateCatalog();
        publish({
          type: "session:changed",
          sessionId: runner.sessionId,
          path: runner.path,
          reason: "run-finished",
        });
      }
      const endedAt = new Date().toISOString();
      const patch: Partial<Run> = {
        status,
        endedAt,
        outputPreview,
        error: errorMessage,
      };
      const updated = this.store.updateRun(run.id, patch);
      const finalRun = updated ?? { ...run, ...patch };
      publish({ type: "run:changed", run: finalRun });
      this.runningJobs.delete(job.id);
      const currentJob = this.store.getJob(job.id);
      if (currentJob) {
        currentJob.lastRun = { id: run.id, status, at: endedAt };
        this.store.saveJob(currentJob);
        publish({ type: "jobs:changed" });
      }
    }
  }

  async whenIdle(): Promise<void> {
    while (this.activeRuns.size > 0) {
      await Promise.allSettled([...this.activeRuns]);
    }
  }
}
