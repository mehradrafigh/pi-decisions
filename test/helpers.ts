import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import decisionsExtension from "../src/extension.ts";

export function harness(output = false) {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, any>();
  const notices: string[] = [];
  const messages: unknown[] = [];
  let branch: any[] = [];
  let active = ["read", "bash", "decide"];
  const api = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: any) => handlers.set(event, handler),
    getActiveTools: () => active,
    setActiveTools: (next: string[]) => { active = next; },
    sendMessage: (message: any) => { messages.push(message); notices.push(message.content); },
    appendEntry: (customType: string, data: unknown) => { branch.push({ type: "custom", customType, data: structuredClone(data) }); },
  };
  const ctx: any = {
    hasUI: true, sessionManager: { getBranch: () => branch },
    ui: { setStatus: () => {}, notify: (message: string) => notices.push(message) },
  };
  const previous = process.env.DECISIONS_OUTPUT_JUDGE;
  try {
    process.env.DECISIONS_OUTPUT_JUDGE = output ? "1" : "0";
    decisionsExtension(api as unknown as ExtensionAPI);
  } finally {
    if (previous === undefined) delete process.env.DECISIONS_OUTPUT_JUDGE;
    else process.env.DECISIONS_OUTPUT_JUDGE = previous;
  }
  return { tools, commands, handlers, notices, messages, api, ctx, getBranch: () => branch, setBranch: (entries: any[]) => { branch = entries; } };
}
