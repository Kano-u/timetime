import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import type { AppEvent } from "../shared/types.ts";

const bus = new EventEmitter();
bus.setMaxListeners(100);

const clients = new Set<Response>();
let heartbeat: NodeJS.Timeout | undefined;

function ensureHeartbeat(): void {
  if (heartbeat) return;
  heartbeat = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(": ping\n\n");
      } catch {
        clients.delete(res);
      }
    }
  }, 25_000);
  heartbeat.unref?.();
}

export function publish(event: AppEvent): void {
  bus.emit("event", event);
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

export function onEvent(listener: (event: AppEvent) => void): () => void {
  bus.on("event", listener);
  return () => bus.off("event", listener);
}

export function handleSse(req: Request, res: Response): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 2000\n\n");
  res.flushHeaders?.();
  clients.add(res);
  ensureHeartbeat();
  const cleanup = () => {
    clients.delete(res);
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
}

export function closeAllSse(): void {
  for (const res of clients) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  clients.clear();
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = undefined;
}
