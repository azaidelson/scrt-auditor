import { query } from "@anthropic-ai/claude-agent-sdk";
import type { CanUseTool, Options, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { findingSchema, type Finding } from "@auditor/shared";

export type EngineProgress = {
  type: "subagent-started" | "subagent-finished" | "reconciling" | "done";
  detail?: string;
};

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

  for await (const message of generator) {
    if (message.type === "assistant" && message.parent_tool_use_id != null) {
      opts.onProgress?.({ type: "subagent-started", detail: message.parent_tool_use_id });
    }
    if (message.type === "result" && message.subtype === "success") {
      lastSuccess = message;
      opts.onProgress?.({ type: "subagent-finished" });
    }
  }

  opts.onProgress?.({ type: "reconciling" });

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
