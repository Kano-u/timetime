import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useSearchParams } from "react-router-dom";
import {
  ArrowUp,
  Folder,
  MessageSquare,
  MessagesSquare,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { SessionProject, TranscriptItem, TranscriptResponse } from "../../shared/types";
import { api, errorMessage, json } from "../api";
import { useAppEvents } from "../events";
import { Transcript } from "../components/Transcript";
import { ConfirmDialog, EmptyState, InlineError, Pill, Spinner } from "../components/ui";
import { cx, formatRelative, sessionTitle, truncate } from "../utils";

export function SessionsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("session") || undefined;

  const [query, setQuery] = useState("");
  const queryRef = useRef(query);
  queryRef.current = query;
  const [projects, setProjects] = useState<SessionProject[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [transcript, setTranscript] = useState<TranscriptResponse | null>(null);
  const transcriptRef = useRef<TranscriptResponse | null>(null);
  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);
  const selectedIdRef = useRef<string | undefined>(selectedId);
  selectedIdRef.current = selectedId;

  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [baseItems, setBaseItems] = useState<TranscriptItem[]>([]);
  const baseItemsRef = useRef<TranscriptItem[]>([]);
  const [liveDelta, setLiveDelta] = useState("");
  const [activeTool, setActiveTool] = useState<string | undefined>(undefined);
  const [runError, setRunError] = useState<string | null>(null);
  const [pendingUser, setPendingUser] = useState<string | null>(null);

  const [composer, setComposer] = useState("");
  const [sending, setSending] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const listTimer = useRef<number | undefined>(undefined);
  const transcriptTimer = useRef<number | undefined>(undefined);
  const transcriptSeq = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  const fetchSessions = useCallback(async (q = queryRef.current, force = false) => {
    try {
      const data = await api<{ projects: SessionProject[] }>(
        `/api/sessions?q=${encodeURIComponent(q)}${force ? "&refresh=1" : ""}`,
      );
      setProjects(data.projects);
      setListError(null);
    } catch (err) {
      setListError(errorMessage(err));
    } finally {
      setListLoading(false);
    }
  }, []);

  const scheduleListRefresh = useCallback(() => {
    window.clearTimeout(listTimer.current);
    listTimer.current = window.setTimeout(() => void fetchSessions(), 600);
  }, [fetchSessions]);

  const fetchTranscript = useCallback(async (id: string) => {
    const seq = ++transcriptSeq.current;
    try {
      const data = await api<TranscriptResponse>(`/api/sessions/${encodeURIComponent(id)}`);
      if (seq !== transcriptSeq.current || selectedIdRef.current !== id) return;
      setTranscript(data);
      setDetailError(null);
      if (data.running) {
        if (!runningRef.current || !transcriptRef.current) {
          baseItemsRef.current = data.items;
        }
        setBaseItems(baseItemsRef.current);
        runningRef.current = true;
        setRunning(true);
        setActiveTool((prev) => data.activeTool ?? prev);
      } else {
        runningRef.current = false;
        setRunning(false);
        setActiveTool(undefined);
        baseItemsRef.current = data.items;
        setBaseItems(data.items);
        setLiveDelta("");
        setPendingUser(null);
      }
    } catch (err) {
      if (seq !== transcriptSeq.current || selectedIdRef.current !== id) return;
      setDetailError(errorMessage(err));
      if ((err as any)?.status === 404) {
        setTranscript(null);
      }
    } finally {
      if (seq === transcriptSeq.current) setDetailLoading(false);
    }
  }, []);

  const scheduleTranscriptRefresh = useCallback(() => {
    window.clearTimeout(transcriptTimer.current);
    transcriptTimer.current = window.setTimeout(() => {
      const id = selectedIdRef.current;
      if (id) void fetchTranscript(id);
    }, 140);
  }, [fetchTranscript]);

  useEffect(() => {
    const timer = window.setTimeout(() => void fetchSessions(query), 220);
    return () => window.clearTimeout(timer);
  }, [query, fetchSessions]);

  useEffect(() => {
    window.clearTimeout(listTimer.current);
    window.clearTimeout(transcriptTimer.current);
    return () => {
      window.clearTimeout(listTimer.current);
      window.clearTimeout(transcriptTimer.current);
    };
  }, []);

  useEffect(() => {
    const id = selectedId;
    selectedIdRef.current = id;
    transcriptSeq.current += 1;
    window.clearTimeout(transcriptTimer.current);
    setTranscript(null);
    transcriptRef.current = null;
    setBaseItems([]);
    baseItemsRef.current = [];
    setRunning(false);
    runningRef.current = false;
    setLiveDelta("");
    setActiveTool(undefined);
    setRunError(null);
    setPendingUser(null);
    setDetailError(null);
    setDeleteOpen(false);
    setDeleteError(null);
    stickRef.current = true;
    if (!id) return;
    setDetailLoading(true);
    void fetchTranscript(id);
  }, [selectedId, fetchTranscript]);

  useAppEvents((event) => {
    if (event.type === "connected") {
      void fetchSessions();
      if (selectedIdRef.current) void fetchTranscript(selectedIdRef.current);
      return;
    }
    if (event.type === "session:delta") {
      const current = transcriptRef.current;
      const matches = event.sessionId === selectedIdRef.current || current?.session.path === event.path;
      if (matches && runningRef.current) {
        setLiveDelta((prev) => prev + event.delta);
      }
      return;
    }
    if (event.type === "session:state") {
      const current = transcriptRef.current;
      const matches = event.sessionId === selectedIdRef.current || current?.session.path === event.path;
      if (!matches) return;
      setActiveTool(event.activeTool);
      if (event.running) {
        if (!runningRef.current) {
          runningRef.current = true;
          setRunning(true);
          const items = transcriptRef.current?.items ?? [];
          baseItemsRef.current = items;
          setBaseItems(items);
          setLiveDelta("");
        }
      } else {
        const wasRunning = runningRef.current;
        runningRef.current = false;
        setRunning(false);
        setActiveTool(undefined);
        if (event.error) setRunError(event.error);
        if (wasRunning) {
          setLiveDelta("");
          setPendingUser(null);
          const id = selectedIdRef.current;
          if (id) void fetchTranscript(id);
        }
      }
      return;
    }
    if (event.type === "session:changed") {
      scheduleListRefresh();
      const current = transcriptRef.current;
      const matches = event.sessionId === selectedIdRef.current || (event.path && current?.session.path === event.path);
      if (!matches) return;
      if (event.reason === "deleted") {
        if (runningRef.current) return;
        setTranscript(null);
        setDetailError("会话已被删除");
        setSearchParams({}, { replace: true });
        return;
      }
      if (!runningRef.current) scheduleTranscriptRefresh();
    }
  });

  const displayItems = useMemo(
    () => (running ? baseItems : transcript?.items ?? []),
    [running, baseItems, transcript],
  );

  useEffect(() => {
    if (!stickRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [displayItems.length, liveDelta, running, pendingUser, activeTool, selectedId]);

  const selectSession = (id: string) => {
    if (id === selectedIdRef.current) return;
    stickRef.current = true;
    setSearchParams({ session: id });
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  };

  const sendMessage = async () => {
    const id = selectedIdRef.current;
    const text = composer.trim();
    if (!id || !text || runningRef.current || sending) return;
    setPendingUser(text);
    setComposer("");
    setRunError(null);
    stickRef.current = true;
    setSending(true);
    try {
      await api(`/api/sessions/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        ...json({ text }),
      });
    } catch (err) {
      setPendingUser(null);
      setRunError(errorMessage(err));
      setComposer((prev) => prev || text);
    } finally {
      setSending(false);
    }
  };

  const abortRun = async () => {
    const id = selectedIdRef.current;
    if (!id || aborting) return;
    setAborting(true);
    try {
      await api(`/api/sessions/${encodeURIComponent(id)}/abort`, { method: "POST" });
    } catch (err) {
      setRunError(errorMessage(err));
    } finally {
      setAborting(false);
    }
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      if (event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (!running && !sending) void sendMessage();
    }
  };

  const confirmDelete = async () => {
    const id = selectedIdRef.current;
    if (!id) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
      setDeleteOpen(false);
      setTranscript(null);
      setSearchParams({}, { replace: true });
      void fetchSessions();
    } catch (err) {
      setDeleteError(errorMessage(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const selectedSession = transcript?.session;
  const hasNoSessions = !listLoading && projects.length === 0;

  return (
    <div className="sessions-layout">
      <aside className="session-list-pane">
        <div className="pane-toolbar">
          <div className="search-box">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={query}
              placeholder="搜索会话…"
              aria-label="搜索会话"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className="search-clear"
                aria-label="清除搜索"
                onClick={() => setQuery("")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            title="刷新会话列表"
            aria-label="刷新会话列表"
            onClick={() => {
              setListLoading(true);
              void fetchSessions(queryRef.current, true);
            }}
          >
            <RefreshCw size={14} className={listLoading ? "spin" : undefined} />
          </button>
        </div>

        {listError && (
          <div className="pane-error">
            <InlineError message={listError} onDismiss={() => setListError(null)} />
          </div>
        )}

        <div className="session-list-scroll">
          {listLoading && projects.length === 0 ? (
            <div className="list-skeleton" aria-label="正在加载会话">
              {Array.from({ length: 7 }).map((_, index) => (
                <div className="skeleton-row" key={index}>
                  <div className="skeleton skeleton-title" />
                  <div className="skeleton skeleton-sub" />
                </div>
              ))}
            </div>
          ) : hasNoSessions ? (
            <EmptyState
              icon={<MessagesSquare size={22} />}
              title={query.trim() ? "没有匹配的会话" : "还没有 Pi 会话"}
              hint={
                query.trim()
                  ? "换个关键词试试，搜索会匹配标题、首条消息、目录和会话 ID。"
                  : "用 Pi 开始一段对话后，会话会自动出现在这里。"
              }
            />
          ) : (
            projects.map((project) => (
              <section className="session-group" key={project.cwd || "__unknown__"}>
                <div className="group-head">
                  <Folder size={12} aria-hidden="true" />
                  <span className="group-path" title={project.cwd || "未知目录"}>
                    {project.cwd || "未知目录"}
                  </span>
                  <span className="group-count">{project.sessions.length}</span>
                </div>
                {project.sessions.map((session) => (
                  <button
                    type="button"
                    key={`${session.id}:${session.path}`}
                    className={cx("session-row", session.id === selectedId && "on")}
                    title={sessionTitle(session)}
                    onClick={() => selectSession(session.id)}
                  >
                    <span className="session-row-main">
                      <span className="session-title">{sessionTitle(session)}</span>
                      <span className="session-meta">
                        {session.messageCount} 条消息 · {formatRelative(session.modified)}
                      </span>
                    </span>
                    {session.running && <span className="run-dot" title="正在运行" />}
                  </button>
                ))}
              </section>
            ))
          )}
        </div>
      </aside>

      <section className="chat-pane">
        {!selectedId ? (
          <div className="chat-placeholder">
            <EmptyState
              icon={<MessageSquare size={24} />}
              title="选择一个会话"
              hint="从左侧列表中打开 Pi 会话，查看完整记录并继续对话。"
            />
          </div>
        ) : detailLoading && !transcript ? (
          <div className="chat-loading">
            <Spinner size={18} />
            <span>正在打开会话…</span>
          </div>
        ) : detailError && !transcript ? (
          <div className="chat-placeholder">
            <EmptyState
              icon={<MessagesSquare size={24} />}
              title="无法打开会话"
              hint={detailError}
              action={
                <button type="button" className="btn" onClick={() => selectedId && fetchTranscript(selectedId)}>
                  重试
                </button>
              }
            />
          </div>
        ) : transcript && selectedSession ? (
          <>
            <header className="chat-head">
              <div className="chat-title-wrap">
                <div className="chat-avatar" aria-hidden="true">
                  <MessageSquare size={15} />
                </div>
                <div className="chat-title-text">
                  <div className="chat-title" title={selectedSession.name || selectedSession.firstMessage}>
                    {selectedSession.name || truncate(sessionTitle(selectedSession), 64)}
                  </div>
                  <div className="chat-sub" title={selectedSession.cwd}>
                    <span className="mono">{selectedSession.id.slice(0, 8)}</span>
                    <span className="sep">·</span>
                    <span className="chat-cwd">{selectedSession.cwd || "未知目录"}</span>
                  </div>
                </div>
              </div>
              <div className="chat-actions">
                {running ? (
                  <Pill tone="running" icon={<Spinner size={11} />}>
                    运行中
                  </Pill>
                ) : (
                  <Pill tone="muted">空闲</Pill>
                )}
                <button
                  type="button"
                  className="icon-btn danger-hover"
                  title="删除会话"
                  aria-label="删除会话"
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </header>

            <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
              {displayItems.length === 0 && !running ? (
                <div className="chat-empty">
                  <EmptyState
                    icon={<MessageSquare size={20} />}
                    title="这个会话还没有消息"
                    hint="在下方输入提示词，让 Pi 继续这段会话。"
                  />
                </div>
              ) : (
                <Transcript
                  items={displayItems}
                  running={running}
                  liveDelta={liveDelta}
                  activeTool={activeTool}
                  pendingUser={pendingUser}
                />
              )}
            </div>

            <div className="composer-area">
              {runError && <InlineError message={runError} onDismiss={() => setRunError(null)} />}
              <div className="composer">
                <textarea
                  value={composer}
                  onChange={(event) => setComposer(event.target.value)}
                  onKeyDown={onComposerKeyDown}
                  placeholder={running ? "Pi 正在运行，可点击中止…" : "给 Pi 发消息…"}
                  aria-label="消息内容"
                  rows={1}
                  spellCheck={false}
                />
                {running ? (
                  <button
                    type="button"
                    className="stop-btn"
                    onClick={() => void abortRun()}
                    disabled={aborting}
                  >
                    {aborting ? <Spinner size={12} /> : <Square size={11} fill="currentColor" />}
                    <span>中止</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="send-btn"
                    onClick={() => void sendMessage()}
                    disabled={!composer.trim() || sending}
                    aria-label="发送消息"
                    title="发送"
                  >
                    {sending ? <Spinner size={14} /> : <ArrowUp size={16} strokeWidth={2.2} />}
                  </button>
                )}
              </div>
              <div className="composer-hint">
                <span>Enter 发送 · Shift+Enter 换行</span>
                <span>{running ? "运行中可随时中止" : "由本机 Pi 执行"}</span>
              </div>
            </div>
          </>
        ) : (
          <div className="chat-placeholder">
            <EmptyState icon={<MessageSquare size={24} />} title="选择一个会话" hint="从左侧打开 Pi 会话。" />
          </div>
        )}
      </section>

      <ConfirmDialog
        open={deleteOpen}
        title="删除会话"
        confirmLabel="删除"
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void confirmDelete()}
      >
        <p>
          确定删除会话「<strong>{selectedSession ? sessionTitle(selectedSession) : "未命名会话"}</strong>」吗？
          会话文件会从磁盘移除，且无法恢复。
        </p>
        <p className="muted-text">
          若仍有定时任务引用该会话，这些任务之后的运行会失败。若会话正在运行，需要先中止。
        </p>
      </ConfirmDialog>
    </div>
  );
}
