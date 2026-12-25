import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  CalendarClock,
  Check,
  Copy,
  History,
  Monitor,
  Moon,
  MessagesSquare,
  Settings2,
  Sun,
} from "lucide-react";
import type { MetaResponse } from "../../shared/types";
import { api, errorMessage } from "../api";
import { useAppEvents, useConnected } from "../events";
import { useTheme, type ThemeMode } from "../theme";
import { cx, formatRelative, relativeFuture } from "../utils";
import { InlineError, Segmented, Sheet, Spinner } from "./ui";

const NAV_ITEMS = [
  { to: "/sessions", label: "会话", icon: MessagesSquare },
  { to: "/schedules", label: "定时任务", icon: CalendarClock },
  { to: "/runs", label: "运行记录", icon: History },
];

const PAGE_TITLES: Record<string, string> = {
  "/sessions": "会话",
  "/schedules": "定时任务",
  "/runs": "运行记录",
};

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 20 20" width="14" height="14">
        <circle cx="10" cy="10" r="7.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M10 5.9V10l2.7 1.7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function SettingsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme, setTheme } = useTheme();
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);

  const loadMeta = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<MetaResponse>("/api/meta");
      setMeta(data);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadMeta();
    const timer = window.setInterval(() => void loadMeta(), 15_000);
    return () => window.clearInterval(timer);
  }, [open, loadMeta]);

  useAppEvents((event) => {
    if (!open) return;
    if (event.type === "jobs:changed" || event.type === "connected") void loadMeta();
  });

  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1400);
    } catch {
      // ignore clipboard permission errors
    }
  };

  const metaRows: Array<{ key: string; label: string; value: string; copyable?: boolean }> = meta
    ? [
        { key: "pi", label: "Pi 会话目录", value: meta.piSessionsDir, copyable: true },
        { key: "data", label: "数据目录", value: meta.dataDir, copyable: true },
        { key: "tz", label: "本机时区", value: meta.timezone },
        {
          key: "sched",
          label: "调度器",
          value: meta.scheduler.running
            ? `运行中${meta.scheduler.nextRunAt ? ` · 下次 ${relativeFuture(meta.scheduler.nextRunAt)}` : " · 暂无待执行任务"}`
            : "已停止",
        },
        { key: "version", label: "版本", value: `timetime ${meta.version}` },
      ]
    : [];

  return (
    <Sheet
      open={open}
      title="设置"
      subtitle="外观与本地运行信息"
      onClose={onClose}
      width={560}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className="settings-body">
        <section className="settings-section">
          <h3>外观</h3>
          <div className="setting-row">
            <div>
              <div className="setting-name">主题</div>
              <div className="setting-hint">默认跟随系统深浅色</div>
            </div>
            <Segmented<ThemeMode>
              ariaLabel="主题"
              value={theme}
              onChange={setTheme}
              options={[
                { value: "system", label: "系统", icon: <Monitor size={13} /> },
                { value: "light", label: "浅色", icon: <Sun size={13} /> },
                { value: "dark", label: "深色", icon: <Moon size={13} /> },
              ]}
            />
          </div>
        </section>

        <section className="settings-section">
          <h3>本地运行信息</h3>
          {error && <InlineError message={error} onDismiss={() => setError(null)} />}
          {metaRows.length > 0 ? (
            <div className="meta-table">
              {metaRows.map((row) => (
                <div className="meta-row" key={row.key}>
                  <span className="meta-label">{row.label}</span>
                  <span className={cx("meta-value", row.copyable && "is-code")}>{row.value}</span>
                  {row.copyable && (
                    <button
                      type="button"
                      className="icon-btn tiny"
                      aria-label={`复制${row.label}`}
                      title={`复制${row.label}`}
                      onClick={() => void copy(row.key, row.value)}
                    >
                      {copied === row.key ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="meta-loading">{loading ? <Spinner /> : null}</div>
          )}
        </section>

        <p className="settings-note">
          会话、模型与凭据由本机 Pi 管理。定时任务会以 Pi 默认工具权限运行，本应用只监听本机回环地址。
        </p>
      </div>
    </Sheet>
  );
}

export function AppShell() {
  const location = useLocation();
  const connected = useConnected();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [globalMeta, setGlobalMeta] = useState<MetaResponse | null>(null);
  const title = PAGE_TITLES[location.pathname] ?? "timetime";

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const data = await api<MetaResponse>("/api/meta");
        if (!cancelled) setGlobalMeta(data);
      } catch {
        // keep previous meta
      }
    };
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useAppEvents((event) => {
    if (event.type === "connected" || event.type === "jobs:changed") {
      void api<MetaResponse>("/api/meta")
        .then(setGlobalMeta)
        .catch(() => undefined);
    }
  });

  const nextGlobal = globalMeta?.scheduler.nextRunAt;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="side-brand">
          <BrandMark />
          <span>timetime</span>
        </div>
        <nav className="side-nav" aria-label="主导航">
          <div className="nav-group-label">Pi</div>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => cx("nav-item", isActive && "on")}
              >
                <Icon size={16} strokeWidth={1.7} aria-hidden="true" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
        <div className="side-foot">
          <button
            type="button"
            className="nav-item side-settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 size={16} strokeWidth={1.7} aria-hidden="true" />
            <span>设置</span>
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{title}</h1>
          <div className="topbar-right">
            {nextGlobal && (
              <span className="topbar-next" title="下一次定时任务">
                <CalendarClock size={13} aria-hidden="true" />
                下次 {formatRelative(nextGlobal)}
              </span>
            )}
            <span className={cx("live-pill", connected && "on")} title={connected ? "实时事件已连接" : "正在连接实时事件"}>
              <i aria-hidden="true" />
              {connected ? "实时更新" : "连接中…"}
            </span>
          </div>
        </header>
        <main className="view">
          <Outlet />
        </main>
      </div>

      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
