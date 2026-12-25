import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Job, Run } from "../shared/types.ts";

const MAX_RUNS = 200;

interface Db {
  version: 1;
  jobs: Job[];
  runs: Run[];
}

export function resolveDataDir(): string {
  return process.env.TIMETIME_DATA_DIR || path.join(os.homedir(), ".timetime");
}

export class Store {
  readonly dataDir: string;
  readonly dbPath: string;
  private db: Db;

  constructor(dataDir = resolveDataDir()) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, "db.json");
    fs.mkdirSync(dataDir, { recursive: true });
    this.db = this.load();
    this.repairInterrupted();
  }

  private load(): Db {
    if (!fs.existsSync(this.dbPath)) {
      return { version: 1, jobs: [], runs: [] };
    }
    const raw = fs.readFileSync(this.dbPath, "utf8");
    try {
      const parsed = JSON.parse(raw) as Partial<Db>;
      return {
        version: 1,
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      };
    } catch (err) {
      throw new Error(`无法解析数据文件 ${this.dbPath}: ${(err as Error).message}`);
    }
  }

  private repairInterrupted(): void {
    const now = new Date().toISOString();
    let changed = false;
    const repaired = new Map<string, Run>();
    for (const run of this.db.runs) {
      if (run.status === "running") {
        run.status = "error";
        run.endedAt = now;
        run.error = run.error || "服务重启中断";
        changed = true;
      }
      repaired.set(run.id, run);
    }
    for (const job of this.db.jobs) {
      if (job.lastRun && job.lastRun.status === "running") {
        const run = repaired.get(job.lastRun.id);
        job.lastRun.status = run?.status ?? "error";
        changed = true;
      }
    }
    if (changed) this.save();
  }

  save(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = path.join(this.dataDir, `db.json.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), "utf8");
    fs.renameSync(tmp, this.dbPath);
  }

  listJobs(): Job[] {
    return this.db.jobs.map((j) => structuredClone(j));
  }

  getJob(id: string): Job | undefined {
    const job = this.db.jobs.find((j) => j.id === id);
    return job ? structuredClone(job) : undefined;
  }

  saveJob(job: Job): void {
    const idx = this.db.jobs.findIndex((j) => j.id === job.id);
    const copy = structuredClone(job);
    if (idx >= 0) this.db.jobs[idx] = copy;
    else this.db.jobs.push(copy);
    this.save();
  }

  deleteJob(id: string): boolean {
    const idx = this.db.jobs.findIndex((j) => j.id === id);
    if (idx < 0) return false;
    this.db.jobs.splice(idx, 1);
    this.save();
    return true;
  }

  addRun(run: Run): void {
    this.db.runs.push(structuredClone(run));
    if (this.db.runs.length > MAX_RUNS) {
      this.db.runs.splice(0, this.db.runs.length - MAX_RUNS);
    }
    this.save();
  }

  updateRun(id: string, patch: Partial<Run>): Run | undefined {
    const run = this.db.runs.find((r) => r.id === id);
    if (!run) return undefined;
    Object.assign(run, patch);
    this.save();
    return structuredClone(run);
  }

  listRuns(jobId?: string): Run[] {
    const runs = jobId ? this.db.runs.filter((r) => r.jobId === jobId) : this.db.runs;
    return runs.map((r) => structuredClone(r)).reverse();
  }
}
