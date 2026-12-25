export type RunStatus = "running" | "success" | "error" | "aborted";

export type Schedule =
  | { kind: "cron"; expr: string; tz: string }
  | { kind: "once"; at: string };

export type Target =
  | { kind: "existing"; sessionPath: string }
  | { kind: "new"; cwd: string };

export interface Job {
  id: string;
  name: string;
  prompt: string;
  schedule: Schedule;
  target: Target;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastRun?: { id: string; status: RunStatus; at: string };
  missedAt?: string;
}

export interface Run {
  id: string;
  jobId: string;
  jobName: string;
  trigger: "schedule" | "manual";
  status: RunStatus;
  startedAt: string;
  endedAt?: string;
  sessionId?: string;
  sessionPath?: string;
  outputPreview?: string;
  error?: string;
}

export interface SessionSummary {
  id: string;
  path: string;
  name?: string;
  firstMessage: string;
  cwd: string;
  created: string;
  modified: string;
  messageCount: number;
  running: boolean;
}

export interface SessionProject {
  cwd: string;
  sessions: SessionSummary[];
}

export type TranscriptBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "image"; label: string };

export interface ToolItem {
  type: "tool";
  id: string;
  toolName: string;
  argsText: string;
  output: string;
  isError: boolean;
  timestamp?: string;
}

export interface AssistantItem {
  type: "assistant";
  id: string;
  blocks: TranscriptBlock[];
  model?: string;
  provider?: string;
  timestamp?: string;
}

export interface UserItem {
  type: "user";
  id: string;
  text: string;
  images: number;
  timestamp?: string;
}

export interface NoteItem {
  type: "note";
  id: string;
  text: string;
  timestamp?: string;
}

export type TranscriptItem = UserItem | AssistantItem | ToolItem | NoteItem;

export interface TranscriptResponse {
  session: SessionSummary;
  items: TranscriptItem[];
  running: boolean;
  activeTool?: string;
}

export interface JobView extends Job {
  nextRunAt?: string | null;
  running: boolean;
  targetLabel: string;
  targetMissing: boolean;
}

export interface SchedulerMeta {
  running: boolean;
  nextRunAt?: string | null;
}

export interface MetaResponse {
  version: string;
  piSessionsDir: string;
  dataDir: string;
  timezone: string;
  scheduler: SchedulerMeta;
}

export interface JobInput {
  name: string;
  prompt: string;
  schedule: Schedule;
  target: Target;
  enabled: boolean;
}

export interface SchedulePreview {
  tz: string;
  next: string[];
}

export type AppEvent =
  | { type: "connected" }
  | { type: "session:delta"; sessionId: string; path: string; delta: string }
  | {
      type: "session:state";
      sessionId: string;
      path: string;
      running: boolean;
      activeTool?: string;
      error?: string;
    }
  | { type: "session:changed"; sessionId?: string; path?: string; reason: string }
  | { type: "run:changed"; run: Run }
  | { type: "jobs:changed" }
  | { type: "meta" };
