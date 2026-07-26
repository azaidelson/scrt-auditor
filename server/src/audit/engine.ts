import { query } from "@anthropic-ai/claude-agent-sdk";
import type { CanUseTool, Options, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { findingSchema, type Finding } from "@auditor/shared";

export type EngineProgress =
  /** The orchestrator spawned a security-auditor via the Agent tool. */
  | { type: "subagent-spawned"; agent: number; task: string }
  /** A subagent invoked a read-only tool. `target` is the file/pattern it acted on. */
  | { type: "subagent-tool"; agent: number; tool: string; target: string }
  /** The orchestrator itself invoked a tool (i.e. not inside any subagent). */
  | { type: "orchestrator-tool"; tool: string; target: string }
  /** The Agent tool_use for this subagent returned - its investigation is over. */
  | { type: "subagent-finished"; agent: number }
  | { type: "reconciling"; agents: number }
  | { type: "done" };

export type QueryFn = (params: { prompt: string; options?: Options }) => Query;

export interface AuditEngineOptions {
  repoDir: string;
  prompt: string;
  /** Number of security-auditor subagents to spawn for this pass. Defaults to 1. */
  agentCount?: number;
  onProgress?: (ev: EngineProgress) => void;
  queryFn?: QueryFn;
  /** When provided, aborting this signal stops the underlying SDK query. */
  signal?: AbortSignal;
}

export interface AuditEngineResult {
  findings: Finding[];
  agents: string[];
  costUsd: number;
  rawResult: string;
  modelId: string;
}

const READ_ONLY_TOOLS = ["Read", "Glob", "Grep", "Agent"] as const;

/** The actual model requested from the SDK for the orchestrator + subagent. */
const ENGINE_MODEL = "sonnet";

const SECURITY_AUDITOR_PROMPT = `You are a security auditor subagent. You have read-only access to the
repository via Read, Glob, and Grep. Investigate the repository for security vulnerabilities relevant
to the audit request you are given. For every issue found, report it as a JSON object with the fields
severity (one of critical|high|medium|low|info), title, location, description, and recommendation. Do
not modify any files - you are read-only.`;

function buildOrchestratorPrompt(userPrompt: string, agentCount: number): string {
  const plural = agentCount === 1 ? "subagent" : "subagents";
  return `You are auditing a codebase for security vulnerabilities. Spawn EXACTLY ${agentCount}
"security-auditor" ${plural} (via the Agent tool), each investigating a distinct partition or aspect of
the repository (for example, a different directory, module, or vulnerability class) so their
investigations do not overlap. The audit should cover the following request:

${userPrompt}

Once all ${agentCount} security-auditor ${plural} have finished investigating, combine their findings and
reply with ONLY a JSON array of findings, where each finding is an object with the fields: severity (one of
critical|high|medium|low|info), title, location, description, and recommendation. Do not include any other
prose outside the JSON array.`;
}

/**
 * Extracts findings from raw model output. Tolerates ```json fences and
 * surrounding prose, and skips any item that fails schema validation.
 */
export function parseFindings(rawResult: string, discoveredBy: string): Finding[] {
  const jsonText = extractJsonArrayText(rawResult);
  if (jsonText === null) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const findings: Finding[] = [];
  let counter = 0;
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const raw = item as Record<string, unknown>;
    counter += 1;
    const candidate = {
      id: `F${counter}`,
      severity: raw.severity,
      title: raw.title,
      location: typeof raw.location === "string" && raw.location.trim().length > 0 ? raw.location : "unspecified",
      description: raw.description,
      recommendation: raw.recommendation,
      discoveredBy,
    };
    const result = findingSchema.safeParse(candidate);
    if (result.success) {
      findings.push(result.data);
    } else {
      // Skip invalid items but don't reuse their ordinal for the next finding's id.
      counter -= 1;
    }
  }
  return findings;
}

/**
 * Strips ```json fences (or bare ``` fences) if present, then finds the
 * outermost JSON array `[...]` in the text. Tracks bracket depth while
 * ignoring brackets that appear inside JSON string literals (e.g. a
 * finding's `description` mentioning "array [1, 2, 3]"), so those don't
 * prematurely close the array and truncate later findings. Returns null if
 * no balanced array is found.
 */
function extractJsonArrayText(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const searchIn = fenced ? fenced[1] : text;

  const start = searchIn.indexOf("[");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  for (let i = start; i < searchIn.length; i++) {
    const ch = searchIn[i];

    if (inString) {
      if (ch === "\\") {
        i++; // skip the escaped character - it can't end the string or be a bracket
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return searchIn.slice(start, i + 1);
      }
    }
  }
  return null;
}

function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/**
 * Renders a tool_use input as a short human-readable target for the audit log,
 * e.g. Read -> "server/src/auth.ts", Grep -> `"jwt.verify" in server/src`.
 * Absolute paths inside the cloned repo are shown repo-relative, since the
 * clone directory is a meaningless temp path to whoever reads the log.
 */
export function describeToolTarget(
  tool: string,
  input: Record<string, unknown>,
  repoDir: string
): string {
  const rel = (value: unknown): string => {
    if (typeof value !== "string" || value.length === 0) return "";
    if (value === repoDir) return ".";
    // Require a path-separator boundary so a sibling dir sharing a string
    // prefix (repoDir "/tmp/clone-ab" vs "/tmp/clone-abc/x") isn't mis-relativized.
    const prefix = repoDir.endsWith("/") ? repoDir : `${repoDir}/`;
    if (!value.startsWith(prefix)) return value;
    return value.slice(prefix.length) || ".";
  };
  const withPath = (pattern: string, path: unknown): string => {
    const where = rel(path);
    return [pattern, where && `in ${where}`].filter(Boolean).join(" ") || "the repository";
  };

  switch (tool) {
    case "Read":
      return rel(input.file_path) || "a file";
    case "Grep":
      return withPath(typeof input.pattern === "string" ? `"${input.pattern}"` : "", input.path);
    case "Glob":
      return withPath(typeof input.pattern === "string" ? input.pattern : "", input.path);
    default: {
      const first = Object.values(input).find((v) => typeof v === "string" && v.length > 0);
      return typeof first === "string" ? truncate(first, 80) : "";
    }
  }
}

export async function runAudit(opts: AuditEngineOptions): Promise<AuditEngineResult> {
  const queryFn = opts.queryFn ?? (query as unknown as QueryFn);
  const agentCount = opts.agentCount ?? 1;

  const canUseTool: CanUseTool = async (toolName) => {
    if ((READ_ONLY_TOOLS as readonly string[]).includes(toolName)) {
      return { behavior: "allow" };
    }
    return { behavior: "deny", message: `Tool "${toolName}" is not permitted during an audit run.` };
  };

  const options: Options = {
    cwd: opts.repoDir,
    settingSources: [],
    // NOTE: do NOT use permissionMode "bypassPermissions" / allowDangerouslySkipPermissions.
    // Claude Code refuses --dangerously-skip-permissions when running as root (which is the
    // case in the container). Headless permission decisions are made entirely by the
    // `canUseTool` callback below (deny-by-default, read-only allowlist), so no bypass flag
    // is needed and there is no interactive prompt to hang on.
    permissionMode: "default",
    allowedTools: [...READ_ONLY_TOOLS],
    disallowedTools: ["Bash", "Write", "Edit", "WebFetch", "WebSearch"],
    agents: {
      "security-auditor": {
        description: "Read-only security auditor that investigates the repository for vulnerabilities.",
        prompt: SECURITY_AUDITOR_PROMPT,
        tools: ["Read", "Glob", "Grep"],
        model: ENGINE_MODEL,
      },
    },
    forwardSubagentText: true,
    maxTurns: 10 + agentCount * 8,
    canUseTool,
  };

  const controller = new AbortController();
  options.abortController = controller;

  if (opts.signal) {
    if (opts.signal.aborted) {
      controller.abort();
    } else {
      opts.signal.addEventListener("abort", () => controller.abort());
    }
  }

  const generator = queryFn({ prompt: buildOrchestratorPrompt(opts.prompt, agentCount), options });

  let lastSuccess: Extract<SDKMessage, { type: "result"; subtype: "success" }> | undefined;

  // Subagents are identified by the id of the orchestrator's Agent tool_use;
  // every message they emit carries it as parent_tool_use_id. We map each one
  // to a small ordinal so the log can say "[2] Read ..." instead of repeating
  // an opaque toolu_... id.
  const agentOrdinals = new Map<string, number>();
  const finishedAgents = new Set<string>();
  let agentCounter = 0;

  /** Registers a subagent (idempotent), announcing it the first time we see it. */
  const announce = (toolUseId: string, task: string | null): number => {
    const known = agentOrdinals.get(toolUseId);
    if (known !== undefined) return known;
    agentCounter += 1;
    agentOrdinals.set(toolUseId, agentCounter);
    // `task` is null when a subagent's own message reaches us before (or
    // without) the spawning Agent tool_use - announce it anyway so its
    // subsequent tool calls aren't attributed to an agent nobody saw start.
    opts.onProgress?.({
      type: "subagent-spawned",
      agent: agentCounter,
      task: task ?? "unspecified scope",
    });
    return agentCounter;
  };

  const contentBlocks = (message: unknown): Record<string, unknown>[] => {
    const content = (message as { message?: { content?: unknown } }).message?.content;
    return Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
  };

  for await (const message of generator) {
    if (message.type === "assistant") {
      const parent = message.parent_tool_use_id;
      for (const block of contentBlocks(message)) {
        if (block.type !== "tool_use") continue;
        const tool = typeof block.name === "string" ? block.name : "";
        const input = (block.input ?? {}) as Record<string, unknown>;

        if (parent == null) {
          // Emitted by the orchestrator itself.
          if (tool === "Agent" || tool === "Task") {
            const task =
              typeof input.description === "string"
                ? input.description
                : typeof input.subagent_type === "string"
                  ? input.subagent_type
                  : null;
            announce(String(block.id), task && truncate(task, 100));
          } else {
            opts.onProgress?.({
              type: "orchestrator-tool",
              tool,
              target: describeToolTarget(tool, input, opts.repoDir),
            });
          }
        } else {
          opts.onProgress?.({
            type: "subagent-tool",
            agent: announce(parent, null),
            tool,
            target: describeToolTarget(tool, input, opts.repoDir),
          });
        }
      }
    }

    // The Agent tool_use's result comes back to the orchestrator as a
    // tool_result - that, not the run-level `result` message, is when a
    // subagent has actually finished.
    if (message.type === "user" && message.parent_tool_use_id == null) {
      for (const block of contentBlocks(message)) {
        if (block.type !== "tool_result") continue;
        const id = String(block.tool_use_id ?? "");
        const agent = agentOrdinals.get(id);
        if (agent !== undefined && !finishedAgents.has(id)) {
          finishedAgents.add(id);
          opts.onProgress?.({ type: "subagent-finished", agent });
        }
      }
    }

    if (message.type === "result" && message.subtype === "success") {
      lastSuccess = message;
    }
  }

  opts.onProgress?.({ type: "reconciling", agents: agentOrdinals.size });

  if (!lastSuccess) {
    throw new Error("Audit engine run produced no successful result message.");
  }

  const findings = parseFindings(lastSuccess.result, "security-auditor");

  opts.onProgress?.({ type: "done" });

  return {
    findings,
    agents: [
      `orchestrator:${ENGINE_MODEL}`,
      ...Array.from({ length: agentCount }, () => `security-auditor:${ENGINE_MODEL}`),
    ],
    costUsd: lastSuccess.total_cost_usd ?? 0,
    rawResult: lastSuccess.result,
    modelId: ENGINE_MODEL,
  };
}
