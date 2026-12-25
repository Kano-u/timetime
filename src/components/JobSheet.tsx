import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Clock3,
  Folder,
  Globe2,
  Search,
  Timer,
} from "lucide-react";
import type {
  JobInput,
  JobView,
  Schedule,
  SchedulePreview,
  SessionProject,
  SessionSummary,
  Target,
} from "../../shared/types";
import { api, errorMessage, json } from "../api";
import {
  CRON_PRESETS,
  cx,
  defaultOnceInput,
  formatDateTimeLong,
  formatRelative,
  fromLocalInput,
  getBrowserTimezone,
  sessionTitle,
  toLocalInput,
} from "../utils";
import { InlineError, Segmented, Sheet, Spinner, Switch } from "./ui";

type ScheduleKind = "cron" | "once";
type TargetKind = "existing" | "new";

interface JobSheetProps {
  open: boolean;
  job: JobView | null;
  onClose: () => void;
  onSaved: () => void;
}

export function JobSheet({ open, job, onClose, onSaved }: JobSheetProps) {
  const browserTz = getBrowserTimezone();
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>("cron");
  const [cronExpr, setCronExpr] = useState("0 9 * * *");
  const [tz, setTz] = useState(browserTz);
  const [onceValue, setOnceValue] = useState(defaultOnceInput());
  const [targetKind, setTargetKind] = useState<TargetKind>("existing");
  const [sessionPath, setSessionPath] = useState("");
  const [newCwd, setNewCwd] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [sessionQuery, setSessionQuery] = useState("");
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [cronPreview, setCronPreview] = useState<{ next: string[]; error: string | null; loading: boolean }>({
    next: [],
    error: null,
    loading: false,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cronInputRef = useRef<HTMLInputElement>(null);

  const loadSessions = async () => {
    setSessionsLoading(true);
    try {
      const data = await api<{ projects: SessionProject[] }>("/api/sessions");
      const flat = data.projects.flatMap((p) => p.sessions);
      flat.sort((a, b) => b.modified.localeCompare(a.modified));
      setSessions(flat);
      setSessionsError(null);
    } catch (err) {
      setSessionsError(errorMessage(err));
    } finally {
      setSessionsLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (job) {
      setName(job.name);
      setPrompt(job.prompt);
      setScheduleKind(job.schedule.kind);
      if (job.schedule.kind === "cron") {
        setCronExpr(job.schedule.expr);
        setTz(job.schedule.tz);
        setOnceValue(defaultOnceInput());
      } else {
        setCronExpr("0 9 * * *");
        setTz(browserTz);
        setOnceValue(toLocalInput(job.schedule.at) || defaultOnceInput());
      }
      setTargetKind(job.target.kind);
      setSessionPath(job.target.kind === "existing" ? job.target.sessionPath : "");
      setNewCwd(job.target.kind === "new" ? job.target.cwd : "");
      setEnabled(job.enabled);
    } else {
      setName("");
      setPrompt("");
      setScheduleKind("cron");
      setCronExpr("0 9 * * *");
      setTz(browserTz);
      setOnceValue(defaultOnceInput());
      setTargetKind("existing");
      setSessionPath("");
      setNewCwd("");
      setEnabled(true);
    }
    setSessionQuery("");
    setFormError(null);
    setCronPreview({ next: [], error: null, loading: false });
  }, [open, job?.id]);

  useEffect(() => {
    if (!open) return;
    void loadSessions();
  }, [open]);

  useEffect(() => {
    if (!open || scheduleKind !== "cron") return;
    const expr = cronExpr.trim();
    if (!expr) {
      setCronPreview({ next: [], error: "请输入 Cron 表达式", loading: false });
      return;
    }
    let cancelled = false;
    setCronPreview((prev) => ({ ...prev, loading: true }));
    const timer = window.setTimeout(async () => {
      try {
        const data = await api<SchedulePreview>("/api/schedule/preview", {
          method: "POST",
          ...json({ schedule: { kind: "cron", expr, tz } }),
        });
        if (!cancelled) setCronPreview({ next: data.next, error: null, loading: false });
      } catch (err) {
        if (!cancelled) setCronPreview({ next: [], error: errorMessage(err), loading: false });
      }
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, scheduleKind, cronExpr, tz]);

  const oncePreview = useMemo(() => {
    const iso = fromLocalInput(onceValue);
    if (!iso) return { iso: null, error: "请选择有效的日期和时间", past: false };
    return { iso, error: null, past: Date.parse(iso) <= Date.now() };
  }, [onceValue]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.path === sessionPath),
    [sessions, sessionPath],
  );

  const filteredSessions = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) =>
      [s.name ?? "", s.firstMessage, s.cwd, s.id].some((v) => v.toLowerCase().includes(q)),
    );
  }, [sessions, sessionQuery]);

  const shownSessions = filteredSessions.slice(0, 40);
  const activePreset = CRON_PRESETS.find((preset) => preset.expr === cronExpr.trim());

  const submit = async () => {
    if (saving) return;
    setFormError(null);
    if (!name.trim()) {
      setFormError("请填写任务名称");
      return;
    }
    if (!prompt.trim()) {
      setFormError("请填写提示词");
      return;
    }

    let schedule: Schedule;
    if (scheduleKind === "cron") {
      const expr = cronExpr.trim();
      if (!expr) {
        setFormError("请填写 Cron 表达式");
        return;
      }
      if (cronPreview.error) {
        setFormError(cronPreview.error);
        return;
      }
      schedule = { kind: "cron", expr, tz };
    } else {
      const iso = fromLocalInput(onceValue);
      if (!iso) {
        setFormError("请选择有效的一次性执行时间");
        return;
      }
      if (enabled && Date.parse(iso) <= Date.now()) {
        setFormError("启用的一次性任务必须在未来时间执行");
        return;
      }
      schedule = { kind: "once", at: iso };
    }

    let target: Target;
    if (targetKind === "existing") {
      if (!sessionPath) {
        setFormError("请选择要续用的会话");
        return;
      }
      target = { kind: "existing", sessionPath };
    } else {
      if (!newCwd.trim()) {
        setFormError("请填写新会话的工作目录");
        return;
      }
      target = { kind: "new", cwd: newCwd.trim() };
    }

    const body: JobInput = {
      name: name.trim(),
      prompt: prompt.trim(),
      schedule,
      target,
      enabled,
    };

    setSaving(true);
    try {
      if (job) {
        await api(`/api/jobs/${job.id}`, { method: "PUT", ...json(body) });
      } else {
        await api("/api/jobs", { method: "POST", ...json(body) });
      }
      onSaved();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      title={job ? "编辑任务" : "新建任务"}
      subtitle={job ? "修改后立即按新计划生效" : "让 Pi 按计划执行一段提示词"}
      width={660}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void submit()} disabled={saving}>
            {saving && <Spinner size={12} />}
            {job ? "保存修改" : "创建任务"}
          </button>
        </>
      }
    >
      <div className="form">
        <InlineError message={formError} onDismiss={() => setFormError(null)} />

        <label className="field">
          <span className="field-label">名称</span>
          <input
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例如：每日站会摘要"
            maxLength={120}
            autoFocus
          />
        </label>

        <label className="field">
          <span className="field-label">提示词</span>
          <textarea
            className="textarea"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Pi 每次运行时要执行的提示词…"
            rows={5}
            spellCheck={false}
          />
          <span className="field-hint">使用 Pi 当前配置的模型、工具与扩展；输出会写入目标会话。</span>
        </label>

        <div className="field">
          <span className="field-label">执行计划</span>
          <Segmented<ScheduleKind>
            ariaLabel="执行计划类型"
            value={scheduleKind}
            onChange={setScheduleKind}
            options={[
              { value: "cron", label: "Cron 周期", icon: <Clock3 size={13} /> },
              { value: "once", label: "一次性", icon: <Timer size={13} /> },
            ]}
          />

          {scheduleKind === "cron" ? (
            <div className="schedule-config">
              <div className="preset-row">
                {CRON_PRESETS.map((preset) => (
                  <button
                    key={preset.expr}
                    type="button"
                    className={cx("chip-btn", activePreset?.expr === preset.expr && "on")}
                    onClick={() => setCronExpr(preset.expr)}
                  >
                    {preset.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={cx("chip-btn", !activePreset && "on")}
                  onClick={() => cronInputRef.current?.focus()}
                >
                  自定义
                </button>
              </div>
              <div className="cron-input-row">
                <input
                  ref={cronInputRef}
                  className="input mono"
                  value={cronExpr}
                  onChange={(event) => setCronExpr(event.target.value)}
                  placeholder="分 时 日 月 周，例如 0 9 * * 1-5"
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="Cron 表达式"
                />
              </div>
              <div className="field-hint tz-hint">
                <Globe2 size={12} />
                <span>
                  Cron 表达式为 5 段（分 时 日 月 周），使用浏览器时区 <code>{tz}</code>
                </span>
              </div>
              <div className="schedule-preview" aria-live="polite">
                {cronPreview.loading ? (
                  <span className="preview-loading">
                    <Spinner size={12} /> 正在计算下一次运行…
                  </span>
                ) : cronPreview.error ? (
                  <span className="preview-error">
                    <AlertCircle size={13} /> {cronPreview.error}
                  </span>
                ) : cronPreview.next.length > 0 ? (
                  <>
                    <div className="preview-title">接下来 {cronPreview.next.length} 次运行</div>
                    {cronPreview.next.map((iso, index) => (
                      <div className="preview-row" key={`${iso}-${index}`}>
                        <span className="preview-index">{index + 1}</span>
                        <span className="preview-date">{formatDateTimeLong(iso)}</span>
                        <span className="preview-rel">{formatRelative(iso)}</span>
                      </div>
                    ))}
                  </>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="schedule-config">
              <input
                className="input"
                type="datetime-local"
                value={onceValue}
                onChange={(event) => setOnceValue(event.target.value)}
                aria-label="一次性执行时间"
              />
              <div className="field-hint tz-hint">
                <Globe2 size={12} />
                <span>
                  按浏览器本地时间（<code>{browserTz}</code>）解释，保存为绝对时间
                </span>
              </div>
              <div className="schedule-preview" aria-live="polite">
                {oncePreview.error ? (
                  <span className="preview-error">
                    <AlertCircle size={13} /> {oncePreview.error}
                  </span>
                ) : (
                  <>
                    <div className="preview-row">
                      <span className="preview-index">1</span>
                      <span className="preview-date">{formatDateTimeLong(oncePreview.iso ?? undefined)}</span>
                      <span className="preview-rel">仅一次</span>
                    </div>
                    <div className={cx("field-hint", oncePreview.past && "warn-text")}>
                      {oncePreview.past
                        ? enabled
                          ? "这个时间已经过去：启用状态下无法保存，请改到未来或先关闭启用。"
                          : "这个时间已经过去：任务会被视为已错过，不会自动执行。"
                        : "将在该时间运行一次，运行后自动停用；离线期间错过不会自动补跑。"}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="field">
          <span className="field-label">执行目标</span>
          <Segmented<TargetKind>
            ariaLabel="执行目标类型"
            value={targetKind}
            onChange={setTargetKind}
            options={[
              { value: "existing", label: "续用已有会话" },
              { value: "new", label: "每次新建会话" },
            ]}
          />

          {targetKind === "existing" ? (
            <div className="schedule-config">
              {sessionsError && <InlineError message={sessionsError} />}
              {sessionPath && (
                <div className={cx("selected-target", !selectedSession && "warn")}>
                  {selectedSession ? <Check size={14} /> : <AlertCircle size={14} />}
                  <div className="selected-target-text">
                    <div className="selected-target-title">
                      {selectedSession
                        ? sessionTitle(selectedSession)
                        : "原目标会话已不存在，请重新选择"}
                    </div>
                    <div className="selected-target-sub" title={selectedSession?.cwd || sessionPath}>
                      {selectedSession?.cwd || sessionPath}
                    </div>
                  </div>
                </div>
              )}
              <div className="search-box picker-search">
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  value={sessionQuery}
                  onChange={(event) => setSessionQuery(event.target.value)}
                  placeholder="搜索要续用的会话…"
                  aria-label="搜索要续用的会话"
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <div className="session-picker" role="listbox" aria-label="会话列表">
                {sessionsLoading && sessions.length === 0 ? (
                  <div className="picker-note">
                    <Spinner size={12} /> 正在加载会话…
                  </div>
                ) : shownSessions.length === 0 ? (
                  <div className="picker-note">没有匹配的会话</div>
                ) : (
                  shownSessions.map((session) => {
                    const active = session.path === sessionPath;
                    return (
                      <button
                        key={`${session.id}:${session.path}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={cx("picker-row", active && "on")}
                        onClick={() => setSessionPath(session.path)}
                      >
                        <span className="picker-row-main">
                          <span className="picker-title">{sessionTitle(session)}</span>
                          <span className="picker-sub" title={session.cwd}>
                            <Folder size={11} /> {session.cwd || "未知目录"} · {formatRelative(session.modified)}
                          </span>
                        </span>
                        {active && <Check size={14} className="picker-check" />}
                      </button>
                    );
                  })
                )}
              </div>
              {filteredSessions.length > shownSessions.length && (
                <div className="field-hint">
                  匹配到 {filteredSessions.length} 个会话，仅显示前 {shownSessions.length} 个，可继续输入关键词缩小范围。
                </div>
              )}
            </div>
          ) : (
            <div className="schedule-config">
              <input
                className="input mono"
                value={newCwd}
                onChange={(event) => setNewCwd(event.target.value)}
                placeholder="工作目录，例如 C:\\projects\\notes 或 ~/notes"
                spellCheck={false}
              />
              <span className="field-hint">
                每次触发时在此目录创建一个新的 Pi 会话，并以任务名称命名；目录必须已经存在。
              </span>
            </div>
          )}
        </div>

        <div className="switch-row">
          <div>
            <div className="switch-title">启用任务</div>
            <div className="field-hint">关闭后不会自动触发，但仍可立即运行或随时重新启用。</div>
          </div>
          <Switch checked={enabled} onChange={setEnabled} label="启用任务" />
        </div>
      </div>
    </Sheet>
  );
}
