import type { AssistantItem, NoteItem, ToolItem, TranscriptBlock, TranscriptItem } from "../../shared/types.ts";

type Obj = Record<string, any>;

const MAX_TOOL_TEXT = 20_000;
const MAX_ARGS_TEXT = 6_000;

function asObj(value: unknown): Obj | undefined {
  return value !== null && typeof value === "object" ? (value as Obj) : undefined;
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断，完整内容见 Pi 会话文件）`;
}

function extractText(content: unknown): { text: string; images: number } {
  if (typeof content === "string") return { text: content, images: 0 };
  if (!Array.isArray(content)) return { text: "", images: 0 };
  const parts: string[] = [];
  let images = 0;
  for (const raw of content) {
    const block = asObj(raw);
    if (!block) continue;
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (block.type === "image") {
      images += 1;
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      parts.push(block.thinking);
    }
  }
  return { text: parts.join("\n"), images };
}

function assistantBlocks(content: unknown): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = blocks[blocks.length - 1];
    if (last && last.type === "text") last.text += text;
    else blocks.push({ type: "text", text });
  };
  if (typeof content === "string") {
    pushText(content);
    return blocks;
  }
  if (!Array.isArray(content)) return blocks;
  for (const raw of content) {
    const block = asObj(raw);
    if (!block) continue;
    if (block.type === "text" && typeof block.text === "string") {
      pushText(block.text);
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      if (block.thinking) blocks.push({ type: "thinking", text: block.thinking });
    } else if (block.type === "image") {
      blocks.push({ type: "image", label: "图片内容" });
    }
  }
  return blocks;
}

function stringifyArgs(args: unknown): string {
  if (args === undefined) return "";
  let text: string;
  if (typeof args === "string") text = args;
  else {
    try {
      text = JSON.stringify(args, null, 2);
    } catch {
      text = String(args);
    }
  }
  return clip(text, MAX_ARGS_TEXT);
}

function entryTimestamp(entry: Obj): string | undefined {
  return typeof entry.timestamp === "string" ? entry.timestamp : undefined;
}

function messageTimestamp(entry: Obj): string | undefined {
  const ts = asObj(entry.message)?.timestamp;
  if (typeof ts === "string") return ts;
  if (typeof ts === "number") return new Date(ts).toISOString();
  return entryTimestamp(entry);
}

/** Convert the active Pi session branch into a compact, UI-friendly transcript. */
export function buildTranscript(entries: unknown[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const tools = new Map<string, ToolItem>();
  let counter = 0;

  for (const rawEntry of entries) {
    const entry = asObj(rawEntry);
    if (!entry) continue;

    if (entry.type === "custom_message") {
      if (entry.display === false) continue;
      const { text, images } = extractText(entry.content);
      if (text || images) {
        const note: NoteItem = {
          type: "note",
          id: String(entry.id ?? `note-${counter++}`),
          text: text || "（图片消息）",
          timestamp: entryTimestamp(entry),
        };
        items.push(note);
      }
      continue;
    }

    if (entry.type === "compaction") {
      items.push({
        type: "note",
        id: String(entry.id ?? `note-${counter++}`),
        text: "上下文已压缩",
        timestamp: entryTimestamp(entry),
      });
      continue;
    }

    if (entry.type === "branch_summary") {
      items.push({
        type: "note",
        id: String(entry.id ?? `note-${counter++}`),
        text: "分支摘要",
        timestamp: entryTimestamp(entry),
      });
      continue;
    }

    if (entry.type !== "message") continue;
    const message = asObj(entry.message);
    if (!message) continue;
    const role = message.role;
    const baseId = String(entry.id ?? `msg-${counter++}`);

    if (role === "system") continue;

    if (role === "user") {
      const { text, images } = extractText(message.content);
      if (!text && images === 0) continue;
      items.push({
        type: "user",
        id: baseId,
        text,
        images,
        timestamp: messageTimestamp(entry),
      });
      continue;
    }

    if (role === "assistant") {
      const blocks = assistantBlocks(message.content);
      if (blocks.length > 0) {
        const item: AssistantItem = {
          type: "assistant",
          id: baseId,
          blocks,
          timestamp: messageTimestamp(entry),
          model: typeof message.model === "string" ? message.model : undefined,
          provider: typeof message.provider === "string" ? message.provider : undefined,
        };
        items.push(item);
      }
      if (Array.isArray(message.content)) {
        let callIndex = 0;
        for (const rawBlock of message.content) {
          const block = asObj(rawBlock);
          if (!block || block.type !== "toolCall") continue;
          const toolIndex = callIndex++;
          const callId =
            typeof block.id === "string" && block.id
              ? block.id
              : `${baseId}:call:${toolIndex}`;
          const tool: ToolItem = {
            type: "tool",
            id: `${baseId}:tool:${toolIndex}`,
            toolName: typeof block.name === "string" ? block.name : "tool",
            argsText: stringifyArgs(block.arguments),
            output: "",
            isError: false,
            timestamp: messageTimestamp(entry),
          };
          tools.set(callId, tool);
          items.push(tool);
        }
      }
      continue;
    }

    if (role === "toolResult") {
      const callId = typeof message.toolCallId === "string" ? message.toolCallId : "";
      let tool = callId ? tools.get(callId) : undefined;
      const { text, images } = extractText(message.content);
      const output = clip(text || (images ? `（${images} 张图片）` : ""), MAX_TOOL_TEXT);
      if (tool) {
        tool.output = output;
        tool.isError = Boolean(message.isError);
        tool.timestamp = messageTimestamp(entry) ?? tool.timestamp;
      } else {
        tool = {
          type: "tool",
          id: `${baseId}:tool`,
          toolName: typeof message.toolName === "string" ? message.toolName : "tool",
          argsText: "",
          output,
          isError: Boolean(message.isError),
          timestamp: messageTimestamp(entry),
        };
        items.push(tool);
      }
      continue;
    }

    if (role === "bashExecution") {
      items.push({
        type: "tool",
        id: baseId,
        toolName: "bash",
        argsText: clip(
          JSON.stringify({ command: typeof message.command === "string" ? message.command : "" }, null, 2),
          MAX_ARGS_TEXT,
        ),
        output: clip(typeof message.output === "string" ? message.output : "", MAX_TOOL_TEXT),
        isError: typeof message.exitCode === "number" && message.exitCode !== 0,
        timestamp: messageTimestamp(entry),
      });
      continue;
    }

    const { text, images } = extractText(message.content ?? message.summary);
    if (text || images) {
      items.push({
        type: "note",
        id: baseId,
        text: text || "（图片消息）",
        timestamp: messageTimestamp(entry),
      });
    }
  }

  return items;
}
