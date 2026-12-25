import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  Clock3,
  CornerDownRight,
  Pencil,
  Play,
  Plus,
  Trash2,
  XCircle,
} from "lucide-react";
import type { JobView, RunStatus } from "../../shared/types";
import { api, errorMessage } from "../api";
import { useAppEvents } from "../events";
import { JobSheet } from "../components/JobSheet";
import { ConfirmDialog, EmptyState, InlineError, Pill, Spinner, Switch } from "../components/ui";
import {
  cx,
  formatDateTime,
  formatRelative,
  RUN_STATUS_LABEL,
  scheduleSummary,
} from "../utils";

function StatusIcon({ status }: { status: RunStatus }) {
  if (status === "running") return <Spinner size={12} />;
  if (status === "success") return <CheckCircle2 size={12} />;
  if (status === "error") return <XCircle size={12} />;
  return <CircleSlash size={12} />;
}

export function SchedulesPage() {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<JobView | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<JobView | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [togglePending, setTogglePending] = useState<Set<string>>(new Set());
  const [runPending, setRunPending] = useState<Set<string>>(new Set());
  const refreshTimer = useRef<number | undefined>(undefined);

  const fetchJobs = useCallback(async () => {
    try {
      const data = await api<{ jobs: JobView[] }>("/api/jobs");
      setJobs(data.jobs);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const scheduleRefresh = useCallback(() => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => void fetchJobs(), 120);
  }, [fetchJobs]);

  useEffect(() => {
    void fetchJobs();
    return () => window.clearTimeout(refreshTimer.current);
  }, [fetchJobs]);

  useAppEvents((event) => {
    if (event.type === "connected" || event.type === "jobs:changed") {
      scheduleRefresh();
    }
  });

  const activeJobs = useMemo(
    () =>
      jobs
        .filter((job) => job.enabled)
        .sort((a, b) => {
          const an = a.nextRunAt ?? "9999";
          const bn = b.nextRunAt ?? "9999";
          return an.localeCompare(bn);
        }),
    [jobs],
  );
  const pausedJobs = useMemo(
    () =>
      jobs
        .filter((job) => !job.enabled)
        .sort((a, b) => (b.missedAt ?? b.updatedAt).localeCompare(a.missedAt ?? a.updatedAt)),
    [jobs],
  );

  const openNew = () => {
    setEditingJob(null);
    setSheetOpen(true);
  };

  const openEdit = (job: JobView) => {
    setEditingJob(job);
    setSheetOpen(true);
  };

  const handleSaved = () => {
    setSheetOpen(false);
    setEditingJob(null);
    void fetchJobs();
  };

  const toggleJob = async (job: JobView, next: boolean) => {
    setTogglePending((prev) => new Set(prev).add(job.id));
    setError(null);
    try {
      await api(`/api/jobs/${job.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: job.name,
          prompt: job.prompt,
          schedule: job.schedule,
          target: job.target,
          enabled: next,
        }),
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTogglePending((prev) => {
        const copy = new Set(prev);
        copy.delete(job.id);
        return copy;
      });
      await fetchJobs();
    }
  };

  const runNow = async (job: JobView) => {
    setRunPending((prev) => new Set(prev).add(job.id));
    setError(null);
    try {
      await api(`/api/jobs/${job.id}/run`, { method: "POST" });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRunPending((prev) => {
        const copy = new Set(prev);
        copy.delete(job.id);
        return copy;
      });
      await fetchJobs();
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api(`/api/jobs/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      await fetchJobs();
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const renderJob = (job: JobView) => {
    const toggling = togglePending.has(job.id);
    const starting = runPending.has(job.id);
    return (
      <div className={cx("job-row", !job.enabled && "paused")} key={job.id}>
        <div className="job-switch">
          <Switch
            checked={job.enabled}
            onChange={(next) => void toggleJob(job, next)}
            disabled={toggling}
            label={`${job.enabled ? "暂停" : "启用"}任务 ${job.name}`}
          />
        </div>
        <div className="job-main">
          <div className="job-title-line">
            <span className="job-name" title={job.name}>
              {job.name}
            </span>
            {job.running && (
              <Pill tone="running" icon={<Spinner size={10} />}>
                运行中
              </Pill>
            )}
            {job.missedAt && (
              <Pill tone="warn" icon={<AlertTriangle size={11} />}>
                已错过
              </Pill>
            )}
            {job.targetMissing && <Pill tone="error">目标丢失</Pill>}
          </div>

          <div className="job-meta">
            <span className="meta-item">
              <Clock3 size={12} aria-hidden="true" />
              <span className="meta-strong">{scheduleSummary(job.schedule)}</span>
              {job.schedule.kind === "cron" && <code className="cron-code">{job.schedule.expr}</code>}
            </span>
            <span className="meta-item meta-target" title={job.targetLabel}>
              <CornerDownRight size={12} aria-hidden="true" />
              <span>{job.targetLabel}</span>
            </span>
          </div>

          <div className="job-meta secondary">
            <span className="meta-item">
              <CalendarClock size={12} aria-hidden="true" />
              {job.enabled ? (
                job.nextRunAt ? (
                  <span>
                    下次 <b>{formatDateTime(job.nextRunAt)}</b>（{formatRelative(job.nextRunAt)}）
                  </span>
                ) : (
                  <span>下一次运行时间未安排</span>
                )
              ) : job.missedAt ? (
                <span>已于 {formatDateTime(job.missedAt)} 错过，未自动执行</span>
              ) : (
                <span>已暂停，不自动运行</span>
              )}
            </span>
            {job.lastRun ? (
              <span className={cx("meta-item last-run", `last-${job.lastRun.status}`)}>
                <StatusIcon status={job.lastRun.status} />
                <span>
                  上次 {RUN_STATUS_LABEL[job.lastRun.status]} · {formatRelative(job.lastRun.at)}
                </span>
              </span>
            ) : (
              <span className="meta-item muted">
                <CircleDashed size={12} aria-hidden="true" />
                <span>尚未运行</span>
              </span>
            )}
          </div>
        </div>

        <div className="job-actions">
          <button
            type="button"
            className="btn ghost sm run-now-btn"
            onClick={() => void runNow(job)}
            disabled={job.running || starting}
            title="立即运行"
          >
            {starting ? <Spinner size={12} /> : <Play size={12} />}
            <span>{job.running ? "运行中" : "运行"}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            title="编辑任务"
            aria-label={`编辑任务 ${job.name}`}
            onClick={() => openEdit(job)}
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            className="icon-btn danger-hover"
            title="删除任务"
            aria-label={`删除任务 ${job.name}`}
            onClick={() => {
              setDeleteError(null);
              setDeleteTarget(job);
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="page-scroll">
      <div className="page-head">
        <p className="page-desc">让 Pi 按计划在已有会话里继续工作，或每次开启一段新会话。</p>
        <button type="button" className="btn primary" onClick={openNew}>
          <Plus size={14} />
          新建任务
        </button>
      </div>

      {error && (
        <div className="page-error">
          <InlineError message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {loading && jobs.length === 0 ? (
        <div className="card list-skeleton">
          {Array.from({ length: 4 }).map((_, index) => (
            <div className="job-row skeleton-job" key={index}>
              <div className="skeleton skeleton-switch" />
              <div className="job-main">
                <div className="skeleton skeleton-title" />
                <div className="skeleton skeleton-sub" />
              </div>
            </div>
          ))}
        </div>
      ) : jobs.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<CalendarClock size={24} />}
            title="还没有定时任务"
            hint="创建一个任务，让 Pi 在指定时间自动续写会话，或在新目录里开启新会话。"
            action={
              <button type="button" className="btn primary" onClick={openNew}>
                <Plus size={14} />
                新建任务
              </button>
            }
          />
        </div>
      ) : (
        <>
          {activeJobs.length > 0 && (
            <section className="list-section">
              <div className="section-head">
                <span className="section-title">启用</span>
                <span className="section-count">{activeJobs.length}</span>
              </div>
              <div className="card list">{activeJobs.map(renderJob)}</div>
            </section>
          )}
          {pausedJobs.length > 0 && (
            <section className="list-section">
              <div className="section-head">
                <span className="section-title">已暂停</span>
                <span className="section-count">{pausedJobs.length}</span>
              </div>
              <div className="card list">{pausedJobs.map(renderJob)}</div>
            </section>
          )}
        </>
      )}

      <JobSheet
        open={sheetOpen}
        job={editingJob}
        onClose={() => {
          setSheetOpen(false);
          setEditingJob(null);
        }}
        onSaved={handleSaved}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        title="删除定时任务"
        confirmLabel="删除"
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      >
        <p>
          确定删除任务「<strong>{deleteTarget?.name}</strong>」吗？删除后不会再自动触发。
        </p>
        <p className="muted-text">已有的运行记录与 Pi 会话都会保留。</p>
      </ConfirmDialog>
    </div>
  );
}
