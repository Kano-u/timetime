import fs from "node:fs";
import path from "node:path";
import {
  DefaultResourceLoader,
  ProjectTrustStore,
  SessionManager,
  SettingsManager,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  getAgentDir,
  hasTrustRequiringProjectResources,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { publish } from "../events.ts";
import { invalidateCatalog } from "./catalog.ts";

const IDLE_MS = 10 * 60 * 1000;

export interface PromptOutcome {
  aborted: boolean;
}

export class SessionRunner {
  readonly path: string;
  readonly sessionId: string;
  readonly session: AgentSession;
  private pending = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private unsub: () => void;
  private changedTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private abortRequested = false;
  private activeTool: string | undefined;
  private disposed = false;

  constructor(sessionPath: string, session: AgentSession, sessionId: string) {
    this.path = sessionPath;
    this.session = session;
    this.sessionId = sessionId || session.sessionId;
    this.unsub = session.subscribe((event) => this.handleEvent(event));
  }

  isBusy(): boolean {
    return this.pending > 0;
  }

  getActiveTool(): string | undefined {
    return this.activeTool;
  }

  requestPrompt(text: string): Promise<PromptOutcome> {
    if (this.disposed) return Promise.reject(new Error("会话运行器已释放"));
    this.clearIdle();
    this.pending += 1;
    if (this.pending === 1) {
      this.publishState({ running: true, activeTool: undefined });
    }
    const run = this.chain.then(() => this.executePrompt(text));
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async executePrompt(text: string): Promise<PromptOutcome> {
    this.abortRequested = false;
    this.activeTool = undefined;
    let errorMessage: string | undefined;
    try {
      await this.session.prompt(text);
      return { aborted: this.abortRequested };
    } catch (err) {
      if (this.abortRequested) {
        return { aborted: true };
      }
      errorMessage = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      this.pending -= 1;
      this.activeTool = undefined;
      const stillBusy = this.pending > 0;
      this.publishState({ running: stillBusy, error: errorMessage });
      if (!stillBusy) this.armIdle();
    }
  }

  async abort(): Promise<void> {
    this.abortRequested = true;
    await this.session.abort();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.changedTimer) clearTimeout(this.changedTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.unsub();
    runners.delete(this.path);
    publish({
      type: "session:state",
      sessionId: this.sessionId,
      path: this.path,
      running: false,
    });
    // session.dispose() alone does not emit session_shutdown, which MCP needs to close servers.
    try {
      await this.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } catch {
      // dispose anyway
    } finally {
      try {
        this.session.dispose();
      } catch {
        // already disposed
      }
    }
  }

  private publishState(extra: { running: boolean; activeTool?: string; error?: string }): void {
    publish({
      type: "session:state",
      sessionId: this.sessionId,
      path: this.path,
      running: extra.running,
      activeTool: extra.activeTool,
      error: extra.error,
    });
  }

  private armIdle(): void {
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      if (this.pending === 0 && !this.disposed) void this.dispose();
    }, IDLE_MS);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private scheduleChanged(reason: string): void {
    if (this.changedTimer) return;
    this.changedTimer = setTimeout(() => {
      this.changedTimer = undefined;
      publish({
        type: "session:changed",
        sessionId: this.sessionId,
        path: this.path,
        reason,
      });
    }, 120);
    this.changedTimer.unref?.();
  }

  private handleEvent(event: any): void {
    switch (event?.type) {
      case "message_update": {
        const update = event.assistantMessageEvent;
        if (update?.type === "text_delta") {
          const delta = update.delta;
          if (typeof delta === "string" && delta) {
            publish({
              type: "session:delta",
              sessionId: this.sessionId,
              path: this.path,
              delta,
            });
          }
        }
        break;
      }
      case "tool_execution_start": {
        this.activeTool = typeof event.toolName === "string" ? event.toolName : "tool";
        this.publishState({ running: true, activeTool: this.activeTool });
        break;
      }
      case "tool_execution_end": {
        this.activeTool = undefined;
        this.publishState({ running: this.pending > 0 });
        this.scheduleChanged("tool");
        break;
      }
      case "entry_appended": {
        this.scheduleChanged("transcript");
        break;
      }
      case "session_info_changed": {
        invalidateCatalog();
        this.scheduleChanged("name");
        break;
      }
      case "agent_settled": {
        this.scheduleChanged("settled");
        break;
      }
      default:
        break;
    }
  }
}

const runners = new Map<string, SessionRunner>();
const opening = new Map<string, Promise<SessionRunner>>();

async function createBoundSession(manager: SessionManager, cwd: string): Promise<AgentSession> {
  const agentDir = getAgentDir();
  // Match Pi's non-interactive trust handling: never auto-trust unreviewed .pi resources.
  const savedTrust = new ProjectTrustStore(agentDir).get(cwd);
  const globalSettings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const projectTrusted =
    savedTrust ??
    (!hasTrustRequiringProjectResources(cwd) || globalSettings.getDefaultProjectTrust() === "always");
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });

  // SDK sessions do not load the CLI's built-in MCP/codemode/tool-search extensions on their own.
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [
      createCodemodeExtension(),
      createToolSearchExtension(),
      createMcpExtension(),
    ],
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    settingsManager,
    resourceLoader,
  });
  try {
    // Emits session_start; MCP connects its servers here.
    await session.bindExtensions({});
    return session;
  } catch (err) {
    session.dispose();
    throw err;
  }
}

export function getOpenRunner(sessionPath: string): SessionRunner | undefined {
  return runners.get(path.resolve(sessionPath));
}

export function isSessionRunning(sessionPath: string): boolean {
  return getOpenRunner(sessionPath)?.isBusy() ?? false;
}

export function getActiveTool(sessionPath: string): string | undefined {
  return getOpenRunner(sessionPath)?.getActiveTool();
}

export async function openRunner(sessionPath: string): Promise<SessionRunner> {
  const resolved = path.resolve(sessionPath);
  const existing = runners.get(resolved);
  if (existing) return existing;
  const inflight = opening.get(resolved);
  if (inflight) return inflight;
  if (!fs.existsSync(resolved)) throw new Error("会话文件不存在");

  const promise = (async () => {
    const manager = SessionManager.open(resolved);
    const cwd = manager.getCwd() || process.cwd();
    const session = await createBoundSession(manager, cwd);
    const runner = new SessionRunner(resolved, session, manager.getSessionId());
    runners.set(resolved, runner);
    return runner;
  })();

  opening.set(resolved, promise);
  try {
    return await promise;
  } finally {
    opening.delete(resolved);
  }
}

export async function createRunnerForNewSession(
  cwd: string,
  name: string,
): Promise<SessionRunner> {
  const manager = SessionManager.create(cwd);
  const session = await createBoundSession(manager, cwd);
  session.setSessionName(name);
  const file = session.sessionFile ?? manager.getSessionFile();
  if (!file) {
    session.dispose();
    throw new Error("Pi 无法创建新的会话文件");
  }
  const resolved = path.resolve(file);
  const runner = new SessionRunner(resolved, session, session.sessionId || manager.getSessionId());
  runners.set(resolved, runner);
  invalidateCatalog();
  publish({
    type: "session:changed",
    sessionId: runner.sessionId,
    path: resolved,
    reason: "created",
  });
  return runner;
}

export function releaseRunner(sessionPath: string): void {
  const runner = runners.get(path.resolve(sessionPath));
  if (runner && !runner.isBusy()) runner.dispose();
}

export function disposeAllRunners(): Promise<void> {
  return Promise.all([...runners.values()].map((runner) => runner.dispose())).then(() => undefined);
}
