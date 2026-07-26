import { describe, it, expect } from "vitest";
import { parseFindings, runAudit, describeToolTarget, type EngineProgress } from "./engine.js";

describe("describeToolTarget", () => {
  it("shows a repo-relative path for files inside the repo dir", () => {
    expect(describeToolTarget("Read", { file_path: "/tmp/clone-ab/server/src/x.ts" }, "/tmp/clone-ab")).toBe(
      "server/src/x.ts",
    );
  });

  it("does NOT mis-relativize a sibling dir sharing a string prefix", () => {
    // "/tmp/clone-abc/x" must not be treated as inside "/tmp/clone-ab".
    expect(describeToolTarget("Read", { file_path: "/tmp/clone-abc/x.ts" }, "/tmp/clone-ab")).toBe(
      "/tmp/clone-abc/x.ts",
    );
  });

  it("renders the repo dir itself as '.'", () => {
    expect(describeToolTarget("Read", { file_path: "/tmp/clone-ab" }, "/tmp/clone-ab")).toBe(".");
  });

  it("describes a Grep with pattern and repo-relative path", () => {
    expect(
      describeToolTarget("Grep", { pattern: "jwt.verify", path: "/tmp/clone-ab/server/src" }, "/tmp/clone-ab"),
    ).toBe('"jwt.verify" in server/src');
  });
});

describe("parseFindings", () => {
  it("parses a clean JSON array into valid Findings with generated ids + discoveredBy", () => {
    const raw = JSON.stringify([
      {
        severity: "high",
        title: "SQLi",
        location: "db.js:3",
        description: "concat",
        recommendation: "parameterize",
      },
      {
        severity: "low",
        title: "Weak random",
        location: "rand.js:1",
        description: "Math.random used for tokens",
        recommendation: "use crypto",
      },
    ]);
    const findings = parseFindings(raw, "security-auditor");
    expect(findings).toHaveLength(2);
    expect(findings[0]).toEqual({
      id: "F1",
      severity: "high",
      title: "SQLi",
      location: "db.js:3",
      description: "concat",
      recommendation: "parameterize",
      discoveredBy: "security-auditor",
    });
    expect(findings[1].id).toBe("F2");
    expect(findings[1].discoveredBy).toBe("security-auditor");
  });

  it("parses a ```json-fenced array with surrounding prose", () => {
    const raw = [
      "Here are the findings I discovered during my review:",
      "",
      "```json",
      JSON.stringify([
        {
          severity: "medium",
          title: "Path traversal",
          location: "upload.js:10",
          description: "user-controlled path",
          recommendation: "sanitize path",
        },
      ]),
      "```",
      "",
      "Let me know if you need more detail.",
    ].join("\n");
    const findings = parseFindings(raw, "security-auditor");
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("Path traversal");
    expect(findings[0].id).toBe("F1");
  });

  it("defaults a missing location to 'unspecified' and keeps the finding valid", () => {
    const raw = JSON.stringify([
      {
        severity: "critical",
        title: "RCE",
        description: "eval on user input",
        recommendation: "remove eval",
      },
    ]);
    const findings = parseFindings(raw, "security-auditor");
    expect(findings).toHaveLength(1);
    expect(findings[0].location).toBe("unspecified");
  });

  it("skips an item with an invalid severity", () => {
    const raw = JSON.stringify([
      {
        severity: "catastrophic",
        title: "Bad severity",
        location: "x.js:1",
        description: "d",
        recommendation: "r",
      },
      {
        severity: "info",
        title: "Fine",
        location: "y.js:2",
        description: "d",
        recommendation: "r",
      },
    ]);
    const findings = parseFindings(raw, "security-auditor");
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe("Fine");
    // id numbering should still reflect generation order (only valid ones kept)
    expect(findings[0].id).toBe("F1");
  });

  it("does not truncate the array when a finding's description contains brackets", () => {
    const raw = JSON.stringify([
      {
        severity: "medium",
        title: "Unsafe deserialization",
        location: "parse.js:5",
        description: 'see array [1, 2, 3] and object {a:1} for the shape being parsed unsafely',
        recommendation: "validate input",
      },
      {
        severity: "high",
        title: "Second finding after the bracketed text",
        location: "other.js:9",
        description: "a real issue that must still be parsed",
        recommendation: "fix it",
      },
    ]);
    const findings = parseFindings(raw, "security-auditor");
    expect(findings).toHaveLength(2);
    expect(findings[0].title).toBe("Unsafe deserialization");
    expect(findings[1].title).toBe("Second finding after the bracketed text");
    expect(findings[1].id).toBe("F2");
  });

  it("parses a finding whose location contains brackets, e.g. arr[0]", () => {
    const raw = JSON.stringify([
      {
        severity: "low",
        title: "Off-by-one",
        location: "arr[0]",
        description: "index handling",
        recommendation: "bounds-check",
      },
    ]);
    const findings = parseFindings(raw, "security-auditor");
    expect(findings).toHaveLength(1);
    expect(findings[0].location).toBe("arr[0]");
  });

  it("returns [] when no array is present", () => {
    expect(parseFindings("I found nothing of note.", "security-auditor")).toEqual([]);
    expect(parseFindings("", "security-auditor")).toEqual([]);
  });
});

function fakeAssistantMessage(parentToolUseId: string | null, content: any[] = []) {
  return {
    type: "assistant" as const,
    message: { id: "msg1", content } as any,
    parent_tool_use_id: parentToolUseId,
    uuid: "u1",
    session_id: "s1",
  };
}

/** The orchestrator spawning a security-auditor via the Agent tool. */
function fakeSpawn(toolUseId: string, description: string) {
  return fakeAssistantMessage(null, [
    { type: "tool_use", id: toolUseId, name: "Agent", input: { description, subagent_type: "security-auditor" } },
  ]);
}

/** A tool call made from inside the subagent identified by `parentToolUseId`. */
function fakeSubagentTool(parentToolUseId: string, name: string, input: Record<string, unknown>) {
  return fakeAssistantMessage(parentToolUseId, [
    { type: "tool_use", id: `${parentToolUseId}-x`, name, input },
  ]);
}

/** The tool_result the orchestrator receives when a subagent returns. */
function fakeToolResult(toolUseId: string) {
  return {
    type: "user" as const,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "done" }] } as any,
    parent_tool_use_id: null,
    uuid: "u3",
    session_id: "s1",
  };
}

function fakeResult(result: string, totalCostUsd: number) {
  return {
    type: "result" as const,
    subtype: "success" as const,
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: false,
    num_turns: 1,
    result,
    stop_reason: null,
    total_cost_usd: totalCostUsd,
    usage: {} as any,
    modelUsage: {},
    permission_denials: [],
    uuid: "u2",
    session_id: "s1",
  };
}

async function* gen<T>(items: T[]): AsyncGenerator<T, void, unknown> {
  for (const item of items) yield item;
}

describe("runAudit", () => {
  it("delegates to the injected queryFn and returns parsed findings, cost, and progress events", async () => {
    const events: EngineProgress[] = [];
    const queryFn = () =>
      gen([
        fakeAssistantMessage("t1"),
        fakeResult(
          JSON.stringify([
            {
              severity: "high",
              title: "SQLi",
              location: "db.js:3",
              description: "concat",
              recommendation: "parameterize",
            },
          ]),
          0.02
        ),
      ]) as any;

    const result = await runAudit({
      repoDir: "/tmp/some-repo",
      prompt: "audit for injection vulnerabilities",
      onProgress: (ev) => events.push(ev),
      queryFn,
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      id: "F1",
      severity: "high",
      title: "SQLi",
      discoveredBy: "security-auditor",
    });
    expect(result.costUsd).toBe(0.02);
    expect(result.agents).toEqual(["orchestrator:sonnet", "security-auditor:sonnet"]);
    expect(result.rawResult).toContain("SQLi");
    expect(result.modelId).toBe("sonnet");

    expect(events.some((e) => e.type === "done")).toBe(true);
  });

  it("reports one spawn per subagent, attributes tool calls to it, and finishes on its tool_result", async () => {
    const events: EngineProgress[] = [];
    const queryFn = () =>
      gen([
        fakeSpawn("t1", "auth & session handling"),
        fakeSpawn("t2", "input validation in API routes"),
        // Many messages from the SAME subagent must NOT re-announce it.
        fakeSubagentTool("t1", "Grep", { pattern: "jwt.verify", path: "/tmp/some-repo/server/src" }),
        fakeSubagentTool("t1", "Read", { file_path: "/tmp/some-repo/server/src/auth/session.ts" }),
        fakeSubagentTool("t2", "Glob", { pattern: "**/routes/*.ts" }),
        fakeToolResult("t1"),
        fakeToolResult("t2"),
        fakeResult(JSON.stringify([]), 0.01),
      ]) as any;

    await runAudit({
      repoDir: "/tmp/some-repo",
      prompt: "audit",
      agentCount: 2,
      onProgress: (ev) => events.push(ev),
      queryFn,
    });

    expect(events.filter((e) => e.type === "subagent-spawned")).toEqual([
      { type: "subagent-spawned", agent: 1, task: "auth & session handling" },
      { type: "subagent-spawned", agent: 2, task: "input validation in API routes" },
    ]);

    expect(events.filter((e) => e.type === "subagent-tool")).toEqual([
      { type: "subagent-tool", agent: 1, tool: "Grep", target: '"jwt.verify" in server/src' },
      { type: "subagent-tool", agent: 1, tool: "Read", target: "server/src/auth/session.ts" },
      { type: "subagent-tool", agent: 2, tool: "Glob", target: "**/routes/*.ts" },
    ]);

    expect(events.filter((e) => e.type === "subagent-finished")).toEqual([
      { type: "subagent-finished", agent: 1 },
      { type: "subagent-finished", agent: 2 },
    ]);

    expect(events.find((e) => e.type === "reconciling")).toEqual({ type: "reconciling", agents: 2 });
  });

  it("announces a subagent seen only via its own messages, and never twice", async () => {
    const events: EngineProgress[] = [];
    const queryFn = () =>
      gen([
        fakeSubagentTool("orphan", "Read", { file_path: "/tmp/some-repo/a.ts" }),
        fakeSubagentTool("orphan", "Read", { file_path: "/tmp/some-repo/b.ts" }),
        fakeResult(JSON.stringify([]), 0.01),
      ]) as any;

    await runAudit({ repoDir: "/tmp/some-repo", prompt: "audit", onProgress: (ev) => events.push(ev), queryFn });

    expect(events.filter((e) => e.type === "subagent-spawned")).toEqual([
      { type: "subagent-spawned", agent: 1, task: "unspecified scope" },
    ]);
    expect(events.filter((e) => e.type === "subagent-tool")).toHaveLength(2);
  });

  it("logs orchestrator-level tool calls separately from subagent ones", async () => {
    const events: EngineProgress[] = [];
    const queryFn = () =>
      gen([
        fakeAssistantMessage(null, [
          { type: "tool_use", id: "o1", name: "Glob", input: { pattern: "**/*.ts" } },
        ]),
        fakeResult(JSON.stringify([]), 0.01),
      ]) as any;

    await runAudit({ repoDir: "/tmp/some-repo", prompt: "audit", onProgress: (ev) => events.push(ev), queryFn });

    expect(events.filter((e) => e.type === "orchestrator-tool")).toEqual([
      { type: "orchestrator-tool", tool: "Glob", target: "**/*.ts" },
    ]);
    expect(events.some((e) => e.type === "subagent-spawned")).toBe(false);
  });

  it("uses the LAST successful result message when multiple are yielded", async () => {
    const queryFn = () =>
      gen([
        fakeAssistantMessage("t1"),
        fakeResult(
          JSON.stringify([
            {
              severity: "low",
              title: "Placeholder finding",
              location: "placeholder.js:1",
              description: "background placeholder",
              recommendation: "ignore",
            },
          ]),
          0.001
        ),
        fakeResult(
          JSON.stringify([
            {
              severity: "critical",
              title: "Real finding",
              location: "real.js:9",
              description: "actual issue",
              recommendation: "fix it",
            },
          ]),
          0.05
        ),
      ]) as any;

    const result = await runAudit({
      repoDir: "/tmp/some-repo",
      prompt: "audit",
      queryFn,
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].title).toBe("Real finding");
    expect(result.costUsd).toBe(0.05);
  });

  it("instructs the orchestrator to spawn the requested agentCount and returns that many security-auditor agents", async () => {
    let capturedPrompt = "";
    const queryFn = (params: { prompt: string; options?: any }) => {
      capturedPrompt = params.prompt;
      return gen([
        fakeAssistantMessage("t1"),
        fakeResult(
          JSON.stringify([
            {
              severity: "medium",
              title: "Some finding",
              location: "a.js:1",
              description: "d",
              recommendation: "r",
            },
          ]),
          0.03
        ),
      ]) as any;
    };

    const result = await runAudit({
      repoDir: "/tmp/some-repo",
      prompt: "audit for injection vulnerabilities",
      agentCount: 3,
      queryFn,
    });

    expect(capturedPrompt).toContain("3");
    expect(capturedPrompt).toMatch(/security-auditor/);
    expect(result.findings).toHaveLength(1);
    expect(result.agents).toEqual([
      "orchestrator:sonnet",
      "security-auditor:sonnet",
      "security-auditor:sonnet",
      "security-auditor:sonnet",
    ]);
  });

  it("defaults to a single security-auditor agent when agentCount is omitted", async () => {
    const queryFn = () =>
      gen([
        fakeAssistantMessage("t1"),
        fakeResult(JSON.stringify([]), 0.001),
      ]) as any;

    const result = await runAudit({
      repoDir: "/tmp/some-repo",
      prompt: "audit",
      queryFn,
    });

    expect(result.agents).toEqual(["orchestrator:sonnet", "security-auditor:sonnet"]);
  });

  it("throws when no successful result message ever arrives", async () => {
    const queryFn = () => gen([fakeAssistantMessage("t1")]) as any;

    await expect(
      runAudit({
        repoDir: "/tmp/some-repo",
        prompt: "audit",
        queryFn,
      })
    ).rejects.toThrow();
  });

  it("wires an already-aborted incoming signal to the SDK abortController and propagates the resulting error", async () => {
    const controller = new AbortController();
    controller.abort();
    const signal = controller.signal;

    const queryFn = (params: { prompt: string; options?: any }) => {
      if (params.options?.abortController?.signal?.aborted) {
        return (async function* () {
          throw new Error("aborted");
        })();
      }
      return gen([fakeAssistantMessage("t1"), fakeResult(JSON.stringify([]), 0.001)]) as any;
    };

    await expect(
      runAudit({
        repoDir: "/tmp/some-repo",
        prompt: "audit",
        queryFn,
        signal,
      })
    ).rejects.toThrow("aborted");
  });
});
