# Agent SDK — validated usage (from Slice 2b spike)

SDK: `@anthropic-ai/claude-agent-sdk@0.3.211`. Ran headless in-process, delegated to a
programmatic read-only subagent, returned 7 correct findings on a planted-vuln repo.

## Working call
```js
import { query } from "@anthropic-ai/claude-agent-sdk";
const q = query({ prompt, options: {
  cwd: repoDir,                 // scopes Read/Grep to the cloned repo
  settingSources: [],           // do NOT load .claude config from repo/user/project
  permissionMode: "bypassPermissions",
  allowDangerouslySkipPermissions: true,   // REQUIRED with bypassPermissions or it throws
  allowedTools: ["Read","Glob","Grep","Agent"],
  disallowedTools: ["Bash","Write","Edit","WebFetch","WebSearch"],
  agents: { "security-auditor": { description, prompt, tools: ["Read","Glob","Grep"], model: "sonnet" } },
  forwardSubagentText: true,    // else only subagent tool_use/tool_result surface, not its text
  model: "sonnet",
  maxTurns: 30,
}});
for await (const m of q) {
  if (m.type === "assistant") { /* m.parent_tool_use_id != null => from a subagent; m.subagent_type set */ }
  if (m.type === "result" && m.subtype === "success") { /* m.result = final text; also total_cost_usd, num_turns */ }
}
```

## Gotchas (must handle in the engine)
- Subagent delegation = built-in `Agent` tool (NOT `Task`); `subagent_type` matches the `agents` key.
- `Agent` defaults `run_in_background: true`: the FIRST result may be a placeholder; consume the
  generator to exhaustion and take the LAST `result` message.
- `settingSources: []` blocks filesystem .claude config but the reported tool catalog still lists
  org tools; ENFORCEMENT held (model never called outside allowedTools). For defense-in-depth use a
  `canUseTool` permission callback that denies anything not in the read-only allowlist.
- Output is NOT guaranteed fence-free JSON — strip ```json fences / tolerate prose; don't JSON.parse raw.
- Model auth: SDK reads ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL from env. For BYOK multi-provider, set
  ANTHROPIC_BASE_URL to the in-app shim; the shim injects the per-job user key to LiteLLM.
- **zod conflict:** SDK peer-deps `zod ^4`; repo pins `zod ^3.23.8`. Installed with `--legacy-peer-deps`
  (SDK gets its own nested zod 4; our code keeps zod 3). We never hand our zod schemas to the SDK, so
  this is safe, but installs must use `--legacy-peer-deps` (or an npm `overrides`/`.npmrc legacy-peer-deps=true`).
- ESM: a script needs node_modules beside it; in-repo `server/dist` runtime already has this.

## Providers validated (all HTTP 200)
- Anthropic: api.anthropic.com/v1/messages (x-api-key).
- OpenAI: api.openai.com/v1 (Bearer), model gpt-4o.
- SecretAI: https://secretai-jedi.scrtlabs.com:21434/v1 (Bearer, vLLM OpenAI-compatible), model gpt-oss:120b.
