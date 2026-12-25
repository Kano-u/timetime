import type { ReactNode } from "react";
import {
  BrainCircuit,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Info,
  PencilLine,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import type { ToolItem, TranscriptItem } from "../../shared/types";
import { cx, formatFullDateTime } from "../utils";
import { Markdown } from "./Markdown";
import { Spinner } from "./ui";

function toolIcon(name: string): ReactNode {
  const lower = name.toLowerCase();
  if (lower.includes("bash") || lower.includes("shell")) return <Terminal size={13} />;
  if (lower.includes("read")) return <FileText size={13} />;
  if (lower.includes("edit") || lower.includes("write")) return <PencilLine size={13} />;
  if (lower.includes("grep") || lower.includes("find") || lower.includes("search")) return <Search size={13} />;
  return <Wrench size={13} />;
}

function toolSummary(argsText: string): string {
  if (!argsText) return "";
  try {
    const parsed = JSON.parse(argsText);
    if (parsed && typeof parsed === "object") {
      for (const key of ["command", "path", "pattern", "query", "file_path", "url"]) {
        if (typeof parsed[key] === "string" && parsed[key]) {
          return parsed[key].replace(/\s+/g, " ").trim();
        }
      }
    }
  } catch {
    // not JSON
  }
  return argsText.replace(/\s+/g, " ").trim();
}

function ToolCard({ item }: { item: ToolItem }) {
  const summary = toolSummary(item.argsText);
  return (
    <details className={cx("tool-card", item.isError && "is-error")}>
      <summary className="tool-summary">
        <ChevronRight size={13} className="tool-chev" aria-hidden="true" />
        <span className="tool-ic" aria-hidden="true">
          {toolIcon(item.toolName)}
        </span>
        <span className="tool-name">{item.toolName}</span>
        {summary && <span className="tool-args">{summary}</span>}
        {item.isError ? <span className="pill pill-error">出错</span> : null}
      </summary>
      <div className="tool-body">
        {item.argsText && (
          <div className="tool-section">
            <div className="tool-label">参数</div>
            <pre className="tool-pre">{item.argsText}</pre>
          </div>
        )}
        <div className="tool-section">
          <div className="tool-label">输出</div>
          {item.output ? (
            <pre className="tool-pre">{item.output}</pre>
          ) : (
            <div className="tool-empty">（无输出）</div>
          )}
        </div>
      </div>
    </details>
  );
}

function AssistantAvatar() {
  return (
    <div className="avatar" aria-hidden="true">
      π
    </div>
  );
}

function MessageTime({ iso }: { iso?: string }) {
  if (!iso) return null;
  return <span className="msg-time">{formatFullDateTime(iso)}</span>;
}

export function Transcript({
  items,
  running,
  liveDelta,
  activeTool,
  pendingUser,
}: {
  items: TranscriptItem[];
  running: boolean;
  liveDelta: string;
  activeTool?: string;
  pendingUser?: string | null;
}) {
  return (
    <div className="transcript">
      {items.map((item) => {
        if (item.type === "user") {
          return (
            <div className="msg user" key={item.id}>
              <div className="user-bubble" title={formatFullDateTime(item.timestamp)}>
                {item.text && <div className="user-text">{item.text}</div>}
                {item.images > 0 && (
                  <div className="user-images">
                    <ImageIcon size={12} /> 附带 {item.images} 张图片
                  </div>
                )}
              </div>
            </div>
          );
        }
        if (item.type === "assistant") {
          if (item.blocks.length === 0) return null;
          return (
            <div className="msg assistant" key={item.id}>
              <AssistantAvatar />
              <div className="assistant-body">
                {item.blocks.map((block, index) => {
                  if (block.type === "text") {
                    return <Markdown key={index} text={block.text} />;
                  }
                  if (block.type === "thinking") {
                    return (
                      <details className="thinking-block" key={index}>
                        <summary>
                          <BrainCircuit size={13} /> 思考过程
                        </summary>
                        <div className="thinking-text">{block.text}</div>
                      </details>
                    );
                  }
                  return (
                    <div className="image-block" key={index}>
                      <ImageIcon size={13} /> {block.label}
                    </div>
                  );
                })}
                <MessageTime iso={item.timestamp} />
              </div>
            </div>
          );
        }
        if (item.type === "tool") {
          return <ToolCard item={item} key={item.id} />;
        }
        return (
          <div className="msg-note" key={item.id}>
            <Info size={12} /> {item.text}
          </div>
        );
      })}

      {pendingUser && (
        <div className="msg user pending">
          <div className="user-bubble">
            <div className="user-text">{pendingUser}</div>
          </div>
        </div>
      )}

      {running && (
        <div className="msg assistant streaming">
          <AssistantAvatar />
          <div className="assistant-body">
            {liveDelta ? (
              <>
                <Markdown text={liveDelta} />
                {!activeTool && <span className="stream-cursor" aria-hidden="true" />}
              </>
            ) : null}
            {activeTool ? (
              <div className="tool-running">
                <Spinner size={12} />
                <span>
                  正在运行 <code>{activeTool}</code>
                </span>
              </div>
            ) : !liveDelta ? (
              <div className="thinking-indicator">
                <span />
                <span />
                <span />
                <em>Pi 正在思考…</em>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
