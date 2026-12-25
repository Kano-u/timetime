import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { type NextFunction, type Request, type Response, Router } from "express";
import type {
  Job,
  JobInput,
  JobView,
  MetaResponse,
  Run,
  Schedule,
  SessionSummary,
  TranscriptResponse,
} from "../shared/types.ts";
import { publish, handleSse } from "./events.ts";
import { JobBusyError, Scheduler, previewSchedule, validateCronExpression, validateTimezone } from "./scheduler.ts";
import type { Store } from "./store.ts";
import {
  deleteSessionFile,
  findSessionById,
  findSessionByPath,
  getPiSessionsDir,
  getSessions,
  groupSessions,
  invalidateCatalog,
  readTranscriptFromEntries,
  readTranscriptFromFile,
} from "./pi/catalog.ts";
import {
  getActiveTool,
  getOpenRunner,
  isSessionRunning,
  openRunner,
} from "./pi/runners.ts";

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function bad(message: string): never {
  throw new HttpError(400, message);
}

function notFound(message: string): never {
  throw new HttpError(404, message);
}

function conflict(message: string): never {
  throw new HttpError(409, message);
}

function str(value: unknown, field: string): string {
  if (typeof value !== "string") bad(`${field} 必须是字符串`);
  return value;
}

function expandTilde(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

function enrichSession(s: SessionSummary): SessionSummary {
  return { ...s, running: isSessionRunning(s.path) };
}

function labelForSession(s: SessionSummary | undefined, sessionPath: string): string {
  if (!s) return `续用：${path.basename(sessionPath)}（已丢失）`;
  const title = s.name || s.firstMessage || "未命名会话";
  const short = title.length > 36 ? `${title.slice(0, 36)}…` : title;
  return `续用：${short}`;
}

function toJobView(job: Job, sessions: SessionSummary[], scheduler: Scheduler): JobView {
  let targetLabel: string;
  let targetMissing = false;
  if (job.target.kind === "existing") {
    const sessionPath = path.resolve(job.target.sessionPath);
    const session = sessions.find((s) => s.path === sessionPath);
    targetMissing = !session || !fs.existsSync(sessionPath);
    targetLabel = labelForSession(session, sessionPath);
  } else {
    targetMissing = !fs.existsSync(job.target.cwd);
    targetLabel = `新会话：${job.target.cwd}${targetMissing ? "（目录不存在）" : ""}`;
  }
  return {
    ...job,
    nextRunAt: scheduler.getNextRunAt(job.id),
    running: scheduler.isRunning(job.id),
    targetLabel,
    targetMissing,
  };
}

async function validateJobInput(body: any, now = Date.now()): Promise<JobInput> {
  if (!body || typeof body !== "object") bad("请求体无效");
  const name = str(body.name, "name").trim();
  if (!name) bad("任务名称不能为空");
  if (name.length > 120) bad("任务名称不能超过 120 个字符");

  const prompt = str(body.prompt, "prompt").trim();
  if (!prompt) bad("提示词不能为空");
  if (prompt.length > 100_000) bad("提示词过长");

  const enabled = body.enabled === undefined ? true : body.enabled;
  if (typeof enabled !== "boolean") bad("enabled 必须是布尔值");

  const rawSchedule = body.schedule;
  if (!rawSchedule || typeof rawSchedule !== "object") bad("缺少定时计划");
  let schedule: Schedule;
  if (rawSchedule.kind === "cron") {
    const expr = str(rawSchedule.expr, "Cron 表达式").trim();
    const tz = str(rawSchedule.tz, "时区").trim();
    try {
      validateCronExpression(expr, tz);
    } catch (err) {
      bad((err as Error).message);
    }
    schedule = { kind: "cron", expr, tz };
  } else if (rawSchedule.kind === "once") {
    const atRaw = str(rawSchedule.at, "执行时间");
    const atMs = Date.parse(atRaw);
    if (Number.isNaN(atMs)) bad("执行时间无效");
    if (enabled && atMs <= now) bad("一次性任务的执行时间必须在未来");
    schedule = { kind: "once", at: new Date(atMs).toISOString() };
  } else {
    bad("不支持的定时类型");
  }

  const rawTarget = body.target;
  if (!rawTarget || typeof rawTarget !== "object") bad("缺少执行目标");
  let target: JobInput["target"];
  if (rawTarget.kind === "existing") {
    const rawPath = str(rawTarget.sessionPath, "会话路径").trim();
    if (!rawPath) bad("请选择要续用的会话");
    const sessionPath = path.resolve(expandTilde(rawPath));
    const session = await findSessionByPath(sessionPath);
    if (!session || !fs.existsSync(sessionPath)) bad("目标会话不存在");
    target = { kind: "existing", sessionPath };
  } else if (rawTarget.kind === "new") {
    const rawCwd = str(rawTarget.cwd, "工作目录").trim();
    if (!rawCwd) bad("请填写新会话的工作目录");
    const cwd = path.resolve(expandTilde(rawCwd));
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(cwd);
    } catch {
      stat = undefined;
    }
    if (!stat || !stat.isDirectory()) bad(`工作目录不存在或不是目录：${cwd}`);
    target = { kind: "new", cwd };
  } else {
    bad("不支持的执行目标");
  }

  return { name, prompt, schedule, target, enabled };
}

export function createApiRouter(store: Store, scheduler: Scheduler): Router {
  const router = Router();

  router.get("/health", (_req, res) => res.json({ ok: true }));

  router.get("/events", (req, res) => handleSse(req, res));

  router.get("/meta", (_req, res) => {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const meta: MetaResponse = {
      version: pkg.version,
      piSessionsDir: getPiSessionsDir(),
      dataDir: store.dataDir,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      scheduler: {
        running: scheduler.running,
        nextRunAt: scheduler.getNextGlobal(),
      },
    };
    res.json(meta);
  });

  router.get("/sessions", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const force = req.query.refresh === "1";
    const projects = await groupSessions(q, force);
    res.json({
      projects: projects.map((p) => ({
        cwd: p.cwd,
        sessions: p.sessions.map(enrichSession),
      })),
    });
  });

  router.get("/sessions/:id", async (req, res) => {
    const session = await findSessionById(req.params.id);
    if (!session) notFound("会话不存在");
    const runner = getOpenRunner(session.path);
    let items;
    try {
      items = runner
        ? readTranscriptFromEntries(runner.session.sessionManager.getBranch())
        : readTranscriptFromFile(session.path);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        invalidateCatalog();
        notFound("会话文件不存在");
      }
      throw err;
    }
    const body: TranscriptResponse = {
      session: enrichSession(session),
      items,
      running: isSessionRunning(session.path),
      activeTool: getActiveTool(session.path),
    };
    res.json(body);
  });

  router.post("/sessions/:id/messages", async (req, res) => {
    const session = await findSessionById(req.params.id);
    if (!session) notFound("会话不存在");
    const rawText = req.body?.text;
    if (typeof rawText !== "string" || !rawText.trim()) bad("消息不能为空");
    const text = rawText.trim();
    if (text.length > 100_000) bad("消息过长");
    if (!fs.existsSync(session.path)) notFound("会话文件不存在");

    let runner;
    try {
      runner = await openRunner(session.path);
    } catch (err) {
      throw new HttpError(500, `无法打开会话：${(err as Error).message}`);
    }
    if (runner.isBusy()) conflict("会话正在运行，请先中止或等待完成");
    void runner.requestPrompt(text).catch(() => {
      // 运行错误通过 SSE session:state 通知界面
    });
    res.status(202).json({ ok: true });
  });

  router.post("/sessions/:id/abort", async (req, res) => {
    const session = await findSessionById(req.params.id);
    if (!session) notFound("会话不存在");
    const runner = getOpenRunner(session.path);
    if (runner && runner.isBusy()) {
      await runner.abort();
    }
    res.json({ ok: true });
  });

  router.delete("/sessions/:id", async (req, res) => {
    const session = await findSessionById(req.params.id);
    if (!session) notFound("会话不存在");
    const runner = getOpenRunner(session.path);
    if (runner) {
      if (runner.isBusy()) conflict("会话正在运行，无法删除");
      void runner.dispose();
    }
    try {
      deleteSessionFile(session.path);
    } catch (err) {
      const message = (err as Error).message;
      if (message.includes("不存在")) notFound(message);
      throw err;
    }
    publish({ type: "session:changed", sessionId: session.id, path: session.path, reason: "deleted" });
    res.json({ ok: true });
  });

  router.post("/schedule/preview", (req, res) => {
    const raw = req.body?.schedule;
    if (!raw || typeof raw !== "object") bad("缺少定时计划");
    let schedule: Schedule;
    if (raw.kind === "cron") {
      const expr = str(raw.expr, "Cron 表达式").trim();
      const tz = str(raw.tz, "时区").trim();
      try {
        validateCronExpression(expr, tz);
      } catch (err) {
        bad((err as Error).message);
      }
      schedule = { kind: "cron", expr, tz };
    } else if (raw.kind === "once") {
      const at = Date.parse(str(raw.at, "执行时间"));
      if (Number.isNaN(at)) bad("执行时间无效");
      schedule = { kind: "once", at: new Date(at).toISOString() };
    } else {
      bad("不支持的定时类型");
    }
    if (schedule.kind === "cron") {
      validateTimezone(schedule.tz);
    }
    try {
      res.json({ next: previewSchedule(schedule, 3) });
    } catch (err) {
      bad((err as Error).message);
    }
  });

  router.get("/jobs", async (_req, res) => {
    const sessions = await getSessions();
    res.json({ jobs: store.listJobs().map((job) => toJobView(job, sessions, scheduler)) });
  });

  router.post("/jobs", async (req, res) => {
    const input = await validateJobInput(req.body);
    const now = new Date().toISOString();
    const job: Job = {
      id: crypto.randomUUID(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    store.saveJob(job);
    scheduler.reschedule(job.id);
    publish({ type: "jobs:changed" });
    const sessions = await getSessions();
    res.status(201).json(toJobView(job, sessions, scheduler));
  });

  router.put("/jobs/:id", async (req, res) => {
    const existing = store.getJob(req.params.id);
    if (!existing) notFound("任务不存在");
    const input = await validateJobInput(req.body);
    const updated: Job = {
      ...existing,
      ...input,
      missedAt: undefined,
      updatedAt: new Date().toISOString(),
    };
    store.saveJob(updated);
    scheduler.reschedule(updated.id);
    publish({ type: "jobs:changed" });
    const sessions = await getSessions();
    res.json(toJobView(updated, sessions, scheduler));
  });

  router.delete("/jobs/:id", (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) notFound("任务不存在");
    if (scheduler.isRunning(job.id)) conflict("任务正在运行，暂不能删除");
    store.deleteJob(job.id);
    scheduler.removeJob(job.id);
    publish({ type: "jobs:changed" });
    res.json({ ok: true });
  });

  router.post("/jobs/:id/run", (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) notFound("任务不存在");
    try {
      const run = scheduler.startManual(job.id);
      res.status(202).json({ run });
    } catch (err) {
      if (err instanceof JobBusyError) conflict(err.message);
      throw err;
    }
  });

  router.get("/runs", (req, res) => {
    const jobId = typeof req.query.jobId === "string" ? req.query.jobId : undefined;
    res.json({ runs: store.listRuns(jobId) });
  });

  return router;
}

export function attachErrorHandling(app: express.Express): void {
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const e = err as any;
    if (e?.type === "entity.parse.failed") {
      res.status(400).json({ error: "请求体不是有效的 JSON" });
      return;
    }
    if (e instanceof HttpError || typeof e?.status === "number") {
      const status = e instanceof HttpError ? e.status : e.status;
      res.status(status).json({ error: e.message || "请求失败" });
      return;
    }
    console.error("[api] 未处理的错误:", err);
    const message = err instanceof Error ? err.message : "服务器内部错误";
    res.status(500).json({ error: message });
  });
}
