import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import decisionsExtension from "../src/extension.ts";
import { DEFAULT_CONFIG } from "../src/settings.ts";

/** Seeded so tests never read, write, or depend on the developer's real ~/.pi/agent. */
export function agentDir(config = true): string {
  const dir = mkdtempSync(join(tmpdir(), "decisions-agent-"));
  if (config) {
    mkdirSync(join(dir, "extensions", "pi-decisions"), { recursive: true });
    writeFileSync(join(dir, "extensions", "pi-decisions", "config.json"), `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  }
  return dir;
}

export function harness(output = false, config = true) {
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
    // Stays set for the harness lifetime: /decisions config resolves the path on save.
    process.env.PI_CODING_AGENT_DIR = agentDir(config);
    decisionsExtension(api as unknown as ExtensionAPI);
  } finally {
    if (previous === undefined) delete process.env.DECISIONS_OUTPUT_JUDGE;
    else process.env.DECISIONS_OUTPUT_JUDGE = previous;
  }
  return { tools, commands, handlers, notices, messages, api, ctx, getBranch: () => branch, setBranch: (entries: any[]) => { branch = entries; } };
}
