import type { RunStatus, Schedule, SessionSummary } from "../shared/types";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function getBrowserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
}

export function sessionTitle(session: Pick<SessionSummary, "name" | "firstMessage">): string {
  const raw = session.name || session.firstMessage || "未命名会话";
  return raw.split("\n")[0].trim() || "未命名会话";
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

const rtf = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });

export function formatRelative(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.round((ms - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 10) return diffSec >= 0 ? "即将" : "刚刚";
  if (abs < 60) return rtf.format(diffSec, "second");
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  if (abs < 86400 * 7) return rtf.format(Math.round(diffSec / 86400), "day");
  return formatDateTime(iso);
}

function parts(iso: string | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

export function formatDateTime(iso: string | undefined): string {
  const d = parts(iso);
  if (!d) return "—";
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat("zh-CN", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export function formatDateTimeLong(iso: string | undefined): string {
  const d = parts(iso);
  if (!d) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export function formatFullDateTime(iso: string | undefined): string {
  const d = parts(iso);
  if (!d) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
}

export function formatDuration(startIso: string, endIso?: string): string {
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return "";
  const ms = Math.max(0, end - start);
  if (ms < 1000) return "<1 秒";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec} 秒`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec ? `${min} 分 ${sec} 秒` : `${min} 分钟`;
  const hours = Math.floor(min / 60);
  return `${hours} 小时 ${min % 60} 分`;
}

export function relativeFuture(iso: string | null | undefined): string {
  if (!iso) return "未安排";
  return `${formatDateTime(iso)}（${formatRelative(iso)}）`;
}

export const CRON_PRESETS = [
  { label: "每天 09:00", expr: "0 9 * * *" },
  { label: "工作日 09:00", expr: "0 9 * * 1-5" },
  { label: "每周一 09:00", expr: "0 9 * * 1" },
  { label: "每小时", expr: "0 * * * *" },
] as const;

export function cronLabel(expr: string): string {
  const trimmed = expr.trim().replace(/\s+/g, " ");
  const preset = CRON_PRESETS.find((p) => p.expr === trimmed);
  if (preset) return preset.label;
  if (trimmed === "* * * * *") return "每分钟";
  if (/^\*\/\d+ \* \* \* \*$/.test(trimmed)) return `每 ${trimmed.split(" ")[0].slice(2)} 分钟`;
  return "自定义 Cron";
}

export function scheduleSummary(schedule: Schedule): string {
  if (schedule.kind === "once") {
    return `一次性 · ${formatDateTimeLong(schedule.at)}`;
  }
  return cronLabel(schedule.expr);
}

export function toLocalInput(iso: string | undefined): string {
  const d = parts(iso);
  if (!d) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function defaultOnceInput(): string {
  const d = new Date(Date.now() + 10 * 60 * 1000);
  d.setSeconds(0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  running: "运行中",
  success: "成功",
  error: "失败",
  aborted: "已中止",
};

export function statusTone(status: RunStatus): string {
  switch (status) {
    case "success":
      return "success";
    case "error":
      return "error";
    case "aborted":
      return "warn";
    default:
      return "running";
  }
}
