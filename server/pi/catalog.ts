import fs from "node:fs";
import path from "node:path";
import type { SessionProject, SessionSummary, TranscriptItem } from "../../shared/types.ts";
import { SessionManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { buildTranscript } from "./transcript.ts";

const CACHE_MS = 5_000;

let cache: { at: number; sessions: SessionSummary[] } | null = null;
let loading: Promise<SessionSummary[]> | null = null;

async function loadCatalog(): Promise<SessionSummary[]> {
  const infos = await SessionManager.listAll();
  return infos.map((info) => ({
    id: info.id,
    path: path.resolve(info.path),
    name: info.name || undefined,
    firstMessage: info.firstMessage || "",
    cwd: info.cwd || "",
    created: info.created instanceof Date ? info.created.toISOString() : String(info.created),
    modified: info.modified instanceof Date ? info.modified.toISOString() : String(info.modified),
    messageCount: info.messageCount,
    running: false,
  }));
}

export async function getSessions(force = false): Promise<SessionSummary[]> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.sessions;
  if (!loading) {
    loading = loadCatalog()
      .then((sessions) => {
        cache = { at: Date.now(), sessions };
        return sessions;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

export function invalidateCatalog(): void {
  cache = null;
}

export function getPiSessionsDir(): string {
  return path.join(getAgentDir(), "sessions");
}

export async function findSessionById(id: string): Promise<SessionSummary | undefined> {
  const sessions = await getSessions();
  const matches = sessions.filter((s) => s.id === id);
  if (matches.length === 0) return undefined;
  matches.sort((a, b) => b.modified.localeCompare(a.modified));
  return matches[0];
}

export async function findSessionByPath(sessionPath: string): Promise<SessionSummary | undefined> {
  const resolved = path.resolve(sessionPath);
  const sessions = await getSessions();
  return sessions.find((s) => s.path === resolved);
}

export async function groupSessions(query: string, force = false): Promise<SessionProject[]> {
  const sessions = await getSessions(force);
  const q = query.trim().toLowerCase();
  const filtered = q
    ? sessions.filter((s) =>
        [s.name ?? "", s.firstMessage, s.cwd, s.id, s.path].some((v) =>
          v.toLowerCase().includes(q),
        ),
      )
    : sessions;

  const groups = new Map<string, SessionSummary[]>();
  for (const session of filtered) {
    const key = session.cwd || "";
    const list = groups.get(key) ?? [];
    list.push(session);
    groups.set(key, list);
  }

  const sortSessions = (list: SessionSummary[]) =>
    [...list].sort((a, b) => b.modified.localeCompare(a.modified));

  const projects: SessionProject[] = [];
  for (const [cwd, list] of groups) {
    projects.push({ cwd, sessions: sortSessions(list) });
  }
  projects.sort((a, b) => {
    const aLatest = a.sessions[0]?.modified ?? "";
    const bLatest = b.sessions[0]?.modified ?? "";
    return bLatest.localeCompare(aLatest);
  });
  return projects;
}

export function readTranscriptFromFile(sessionPath: string): TranscriptItem[] {
  const manager = SessionManager.open(sessionPath);
  return buildTranscript(manager.getBranch());
}

export function readTranscriptFromEntries(entries: unknown[]): TranscriptItem[] {
  return buildTranscript(entries);
}

export function deleteSessionFile(sessionPath: string): void {
  const resolved = path.resolve(sessionPath);
  if (!resolved.endsWith(".jsonl")) throw new Error("无效的会话文件路径");
  if (!fs.existsSync(resolved)) throw new Error("会话文件不存在");
  fs.unlinkSync(resolved);
  invalidateCatalog();
}
