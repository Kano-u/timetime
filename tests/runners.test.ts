import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import {
  createRunnerForNewSession,
  disposeAllRunners,
  openRunner,
} from "../server/pi/runners.ts";

const SERVER_SCRIPT = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (!req.id) return;
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: req.id,
      result: { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1.0" } }
    }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: req.id,
      result: { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }] }
    }) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }) + "\\n");
  }
});
`;

function writeProjectMcp(dir: string, serverScript: string, exposure?: string): void {
  fs.mkdirSync(path.join(dir, ".pi"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".pi", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        probe: {
          command: process.execPath,
          args: [serverScript],
          ...(exposure ? { exposure } : {}),
        },
      },
    }),
  );
}

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(check(), "timed out waiting for MCP tools");
}

test("scheduled runner sessions load project MCP when trusted, skip it when untrusted", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "timetime-runners-mcp-"));
  const agentDir = path.join(tmp, "agent");
  const trustedCwd = path.join(tmp, "trusted-project");
  const untrustedCwd = path.join(tmp, "untrusted-project");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(trustedCwd, { recursive: true });
  fs.mkdirSync(untrustedCwd, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "settings.json"), "{}");

  const serverScript = path.join(tmp, "mcp-server.mjs");
  fs.writeFileSync(serverScript, SERVER_SCRIPT);
  writeProjectMcp(trustedCwd, serverScript);
  writeProjectMcp(untrustedCwd, serverScript);
  new ProjectTrustStore(agentDir).set(trustedCwd, true);

  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    await disposeAllRunners();
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  const created = await createRunnerForNewSession(trustedCwd, "mcp-test");
  await waitFor(() => created.session.getAllTools().some((tool) => tool.name === "mcp__probe__ping"));
  assert.ok(created.session.getActiveToolNames().includes("codemode"));

  // Continuing an existing session goes through openRunner and must also bind MCP.
  created.session.sessionManager.appendMessage({
    role: "user",
    content: "hello",
    timestamp: Date.now(),
  });
  assert.ok(fs.existsSync(created.path));
  await created.dispose();
  const reopened = await openRunner(created.path);
  await waitFor(() => reopened.session.getAllTools().some((tool) => tool.name === "mcp__probe__ping"));

  const untrusted = await createRunnerForNewSession(untrustedCwd, "untrusted-mcp-test");
  assert.ok(!untrusted.session.getAllTools().some((tool) => tool.name.startsWith("mcp__")));
  await disposeAllRunners();
});
