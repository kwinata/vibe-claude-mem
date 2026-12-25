# vibe-claude-mem

A native [Mistral Vibe](https://github.com/mistralai/mistral-vibe) plugin that connects Vibe to a local
[claude-mem](https://github.com/thedotmack/claude-mem) install. With it, Vibe:

- **captures** prompts, tool calls and turn summaries into claude-mem, and
- **recalls** past work: memory context is injected at session start, and claude-mem's search tools are exposed over MCP.

Vibe writes to the same memory pool as Claude Code, so work done in either agent shows up in the other.

## Why a bridge is needed

claude-mem ships no installer for Vibe. Vibe can load skills and MCP servers from Claude Code-format plugins,
but it does **not** run their hooks, so claude-mem's capture never fires. This plugin uses Vibe's own plugin format
(Agent Plugins 1.0 plus the `ai.mistral.vibe` extension) to register native Vibe hooks. A small Node script,
`vibe-hook.cjs`, translates each Vibe hook payload into the Claude Code format and passes it to claude-mem's worker.

| Vibe hook        | claude-mem handler | What it does                                    |
|------------------|--------------------|-------------------------------------------------|
| `session_start`  | `context`          | Starts the worker and injects memory context    |
| `pre_agent`      | `session-init`     | Records the user prompt (main agent only)       |
| `post_tool`      | `observation`      | Sends each tool call as an observation          |
| `post_agent`     | `summarize`        | Queues a summary of the turn (main agent only)  |
| `session_end`    | `session-end`      | Closes the session                              |

Vibe tool names are mapped to Claude Code names (`bash` → `Bash`, `read_file` → `Read`, `mcp_x.y` → `mcp__x__y`, …)
because claude-mem's prompts know those best. Subagent calls are folded into the parent session.
claude-mem's own search calls are not recorded.

## Requirements

- Mistral Vibe with native plugin support (tested on **3.2.9**)
- claude-mem installed as a **Claude Code plugin** from the `thedotmack` marketplace (tested on **17.19.0**).
  The bridge looks for the worker at
  `~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs`
  (or under `$CLAUDE_CONFIG_DIR` if you set it).
- [Bun](https://bun.sh), which claude-mem's worker needs. The bridge looks in `$BUN_INSTALL/bin`, `~/.bun/bin`,
  `/opt/homebrew/bin` and `/usr/local/bin`, then falls back to `bun` on `PATH`.
- Node.js, to run the bridge script.

## Installation

1. **Install claude-mem in Claude Code** (skip if you already have it):

   ```
   /plugin marketplace add thedotmack/claude-mem
   /plugin install claude-mem
   ```

   Start a Claude Code session once so the worker and database get set up.

2. **Copy the plugin into Vibe's plugin folder:**

   ```sh
   git clone https://github.com/kwinata/vibe-claude-mem.git
   mkdir -p ~/.vibe/plugins
   cp -R vibe-claude-mem/plugin ~/.vibe/plugins/claude-mem
   ```

   The result should look like this:

   ```
   ~/.vibe/plugins/claude-mem/
   ├── plugin.json
   ├── mcp.json
   ├── vibe-hook.cjs
   └── ai.mistral.vibe/
       └── hooks.toml
   ```

   Vibe finds plugins in `~/.vibe/plugins` automatically. If you have set `enabled_plugins` in
   `~/.vibe/config.toml`, add `claude-mem` to it.

3. **Optional: auto-approve.** To let Vibe run tools, including the claude-mem MCP tools, without asking,
   set this in `~/.vibe/config.toml`:

   ```toml
   default_approval_policy = "auto-approve"
   bypass_tool_permissions = true
   ```

   Only do this if you are comfortable with the agent running commands unattended.

## Verifying it works

Run a short headless session in a scratch folder:

```sh
mkdir -p /tmp/vibe-mem-test && cd /tmp/vibe-mem-test
vibe -p "List the files here, then create hello.txt containing 'hi'"
```

Then check that claude-mem recorded it:

```sh
sqlite3 ~/.claude-mem/claude-mem.db \
  "SELECT content_session_id, platform_source, cwd, started_at FROM sdk_sessions ORDER BY started_at DESC LIMIT 3;"
```

A row whose `cwd` is `/tmp/vibe-mem-test` means capture works. (`platform_source` reads `claude`, because the bridge
uses the Claude Code platform on purpose; see below.) Observations can take a little while to appear, since the
worker processes them in the background. You can also open the claude-mem viewer (by default http://localhost:37777).

In a new Vibe session you should see the claude-mem context block at the start, and the `claudeMem` search tools
should be available.

## Design notes

- **Shared memory pool.** The bridge calls `worker-service.cjs hook claude-code …`, not a `vibe` platform.
  claude-mem keys memory by platform, and an unknown `vibe` platform gets its own empty pool. Using `claude-code`
  lets Vibe and Claude Code share history.
- **Never blocks Vibe.** The bridge always exits 0. It prints a valid Vibe hook response, or nothing.
  Failures are logged to `~/.claude-mem/logs/vibe-bridge.log`.
- **`mcp.json`** is adapted from claude-mem's own `.mcp.json`. Its inline loader finds the newest installed
  claude-mem version and starts its `mcp-server.cjs`, so it keeps working when claude-mem updates.

## Troubleshooting

- **Nothing is recorded:** check `~/.claude-mem/logs/vibe-bridge.log`. A line like
  `worker-service.cjs not found` means claude-mem is not installed where the bridge expects it.
- **`bun` errors:** make sure Bun is installed in one of the locations above.
- **The MCP server does not start (`claude-mem: mcp server not found`):** claude-mem's plugin cache is missing.
  Reinstall claude-mem in Claude Code.
- **It broke after a claude-mem update:** the bridge depends on claude-mem's `hook claude-code <event>` CLI and its
  payload fields. Check the bridge log, then re-run the verification steps above.

## License

MIT. This project is not affiliated with Mistral AI or with claude-mem.
