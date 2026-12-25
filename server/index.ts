import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { attachErrorHandling, createApiRouter } from "./api.ts";
import { closeAllSse } from "./events.ts";
import { Scheduler } from "./scheduler.ts";
import { Store } from "./store.ts";
import { disposeAllRunners } from "./pi/runners.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

const store = new Store();
const scheduler = new Scheduler(store);
scheduler.start();

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use("/api", createApiRouter(store, scheduler));
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "接口不存在" });
});

const indexHtml = path.join(distDir, "index.html");
if (fs.existsSync(indexHtml)) {
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.method === "GET" && !req.path.startsWith("/api")) {
      res.sendFile(indexHtml);
      return;
    }
    next();
  });
} else {
  app.get("/", (_req, res) => {
    res
      .status(200)
      .type("text/plain")
      .send("timetime 前端尚未构建。开发模式请打开 Vite 地址（默认 http://127.0.0.1:5173），或运行 npm run build。");
  });
}

attachErrorHandling(app);

const port = Number(process.env.TIMETIME_PORT || 30144);
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`[timetime] http://127.0.0.1:${port}`);
  console.log(`[timetime] 数据目录: ${store.dataDir}`);
});
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[timetime] 端口 ${port} 已被占用，可用 TIMETIME_PORT 环境变量指定其他端口。`);
  } else {
    console.error("[timetime] 服务启动失败:", err);
  }
  process.exit(1);
});

let shuttingDown = false;
function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  scheduler.stop();
  void disposeAllRunners();
  closeAllSse();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
