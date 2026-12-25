import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleSlash,
  History,
  MessageSquare,
  RefreshCw,
  XCircle,
} from "lucide-react";
import type { AppEvent, Run } from "../../shared/types";
import { api, errorMessage } from "../api";
import { useAppEvents } from "../events";
import { EmptyState, InlineError, Pill, Spinner, type PillTone } from "../components/ui";
import {
  cx,
  formatDuration,
  formatFullDateTime,
  RUN_STATUS_LABEL,
  statusTone,
} from "../utils";

function RunStatusIcon({ status }: { status: Run["status"] }) {
  if (status === "running") return <Spinner size={16} />;
  if (status === "success") return <CheckCircle2 size={17} />;
  if (status === "error") return <XCircle size={17} />;
  return <CircleSlash size={17} />;
}

export function RunsPage() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const refreshTimer = useRef<number | undefined>(undefined);

  const fetchRuns = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ runs: Run[] }>("/api/runs");
      setRuns(data.runs);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRuns();
    return () => window.clearTimeout(refreshTimer.current);
  }, [fetchRuns]);

  useAppEvents((event: AppEvent) => {
    if (event.type === "connected") {
      void fetchRuns();
      return;
    }
    if (event.type === "run:changed") {
      setRuns((prev) => {
        const idx = prev.findIndex((run) => run.id === event.run.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = event.run;
          return copy;
        }
        return [event.run, ...prev];
      });
    }
  });

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const copy = new Set(prev);
      if (copy.has(id)) copy.delete(id);
      else copy.add(id);
      return copy;
    });
  };

  return (
    <div className="page-scroll">
      <div className="page-head">
        <p className="page-desc">最近 200 次定时与手动运行的结果摘要；完整记录保留在对应 Pi 会话中。</p>
        <button
          type="button"
          className="btn"
          onClick={() => void fetchRuns()}
          disabled={loading}
        >
          <RefreshCw size={13} className={loading ? "spin" : undefined} />
          刷新
        </button>
      </div>

      {error && (
        <div className="page-error">
          <InlineError message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {loading && runs.length === 0 ? (
        <div className="card list-skeleton">
          {Array.from({ length: 4 }).map((_, index) => (
            <div className="run-row skeleton-run" key={index}>
              <div className="skeleton skeleton-avatar" />
              <div className="run-main">
                <div className="skeleton skeleton-title" />
                <div className="skeleton skeleton-sub" />
              </div>
            </div>
          ))}
        </div>
      ) : runs.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<History size={24} />}
            title="还没有运行记录"
            hint="定时任务到点触发，或在任务列表点击「运行」后，结果会出现在这里。"
            action={
              <Link to="/schedules" className="btn">
                查看定时任务
              </Link>
            }
          />
        </div>
      ) : (
        <div className="card list">
          {runs.map((run) => {
            const isExpanded = expanded.has(run.id);
            const output = run.outputPreview ?? "";
            const preview = output.length > 180 || output.includes("\n");
            return (
              <div className="run-row" key={run.id}>
                <div className={cx("run-status-icon", `run-${run.status}`)}>
                  <RunStatusIcon status={run.status} />
                </div>
                <div className="run-main">
                  <div className="run-title-line">
                    <span className="run-job-name" title={run.jobName}>
                      {run.jobName}
                    </span>
                    <Pill tone="muted">{run.trigger === "manual" ? "手动" : "定时"}</Pill>
                    <Pill tone={statusTone(run.status) as PillTone} icon={run.status === "running" ? <Spinner size={10} /> : undefined}>
                      {RUN_STATUS_LABEL[run.status]}
                    </Pill>
                  </div>
                  <div className="run-meta">
                    <span>{formatFullDateTime(run.startedAt)}</span>
                    <span className="sep">·</span>
                    <span>
                      {run.status === "running"
                        ? `已运行 ${formatDuration(run.startedAt)}`
                        : `耗时 ${formatDuration(run.startedAt, run.endedAt)}`}
                    </span>
                  </div>

                  {run.error && (
                    <div className="run-error">
                      <XCircle size={13} aria-hidden="true" />
                      <span>{run.error}</span>
                    </div>
                  )}

                  {output && (
                    <div className="run-output-wrap">
                      <div className={cx("run-output", !isExpanded && preview && "clamped")}>{output}</div>
                      {preview && (
                        <button
                          type="button"
                          className="run-expand"
                          onClick={() => toggleExpanded(run.id)}
                        >
                          {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          {isExpanded ? "收起输出" : "展开全部输出"}
                        </button>
                      )}
                    </div>
                  )}

                  {run.status === "running" && !output && (
                    <div className="run-pending">
                      <Spinner size={12} /> Pi 正在处理提示词…
                    </div>
                  )}
                </div>
                <div className="run-side">
                  {run.sessionId ? (
                    <Link
                      to={`/sessions?session=${encodeURIComponent(run.sessionId)}`}
                      className="btn ghost sm"
                    >
                      <MessageSquare size={12} />
                      查看会话
                    </Link>
                  ) : run.status === "running" ? (
                    <span className="run-side-note">等待会话…</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
