#!/usr/bin/env node
// Bridge: Mistral Vibe hook payloads -> claude-mem's Claude Code hook handlers.
// Usage (from hooks.toml): node vibe-hook.cjs <session_start|pre_agent|post_tool|post_agent|session_end>
// Never fails the Vibe hook: prints either a valid Vibe response JSON or nothing, and exits 0.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const LOG = path.join(HOME, '.claude-mem', 'logs', 'vibe-bridge.log');

function log(msg) {
  try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`); } catch {}
}

function findBun() {
  const cands = [process.env.BUN_INSTALL && path.join(process.env.BUN_INSTALL, 'bin', 'bun'),
    path.join(HOME, '.bun', 'bin', 'bun'), '/opt/homebrew/bin/bun', '/usr/local/bin/bun'].filter(Boolean);
  return cands.find((p) => fs.existsSync(p)) || 'bun';
}

function findWorker() {
  const p = path.join(CLAUDE_DIR, 'plugins', 'marketplaces', 'thedotmack', 'plugin', 'scripts', 'worker-service.cjs');
  return fs.existsSync(p) ? p : null;
}

// Vibe builtin tool -> Claude Code tool name (claude-mem's prompts know these best).
const TOOL_MAP = {
  bash: 'Bash', process_start: 'Bash', read_file: 'Read', write_file: 'Write',
  edit_file: 'Edit', search_replace: 'Edit', grep: 'Grep', glob: 'Glob',
  web_search: 'WebSearch', web_fetch: 'WebFetch', todo: 'TodoWrite',
};

function mapToolName(name) {
  if (!name) return name;
  const m = /^mcp_([^.]+)\.(.+)$/.exec(name);
  if (m) return `mcp__${m[1]}__${m[2]}`;
  const short = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
  return TOOL_MAP[short] || short;
}

function runHook(event, payload) {
  const worker = findWorker();
  if (!worker) { log(`worker-service.cjs not found; skipped ${event}`); return null; }
  const r = spawnSync(findBun(), [worker, 'hook', 'claude-code', event], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 110000,
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: path.dirname(path.dirname(worker)) },
  });
  if (r.error || r.status !== 0) {
    log(`${event} failed: ${r.error ? r.error.message : `exit ${r.status}`} ${String(r.stderr || '').slice(0, 500)}`);
  }
  const out = String(r.stdout || '').trim();
  if (!out) return null;
  try { return JSON.parse(out); } catch { return null; }
}

function startWorker() {
  const worker = findWorker();
  if (!worker) return;
  const r = spawnSync(findBun(), [worker, 'start'], { encoding: 'utf8', timeout: 55000,
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: path.dirname(path.dirname(worker)) } });
  if (r.error || r.status !== 0) log(`worker start failed: ${r.error ? r.error.message : `exit ${r.status}`}`);
}

function contextOf(res) {
  const ctx = res && res.hookSpecificOutput && res.hookSpecificOutput.additionalContext;
  return typeof ctx === 'string' && ctx.trim() ? ctx : null;
}

function emit(obj) {
  if (obj) process.stdout.write(JSON.stringify(obj));
}

function main() {
  const event = process.argv[2];
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}
  const cwd = input.cwd || process.cwd();
  // Subagent calls fold into the parent session, tagged with the subagent's id.
  const sessionId = input.parent_session_id || input.session_id;
  if (!sessionId) return;
  const base = { session_id: sessionId, cwd };
  if (input.parent_session_id) base.agent_id = input.session_id;

  switch (event) {
    case 'session_start': {
      startWorker();
      const source = input.source === 'fork' ? 'resume' : input.source;
      const ctx = contextOf(runHook('context', { ...base, source }));
      if (ctx) emit({ hook_specific_output: { additional_context: ctx } });
      break;
    }
    case 'pre_agent': {
      if (input.parent_session_id) break;
      const ctx = contextOf(runHook('session-init', { ...base, prompt: input.prompt || '' }));
      if (ctx) emit({ hook_specific_output: { additional_context: ctx } });
      break;
    }
    case 'post_tool': {
      const name = input.tool_name || '';
      if (/mcp_search|claudeMem/i.test(name)) break; // don't record claude-mem's own lookups
      const response = input.tool_output != null ? input.tool_output
        : (input.tool_output_text != null ? input.tool_output_text : input.tool_error);
      runHook('observation', {
        ...base,
        tool_name: mapToolName(name),
        tool_input: input.tool_input || {},
        tool_response: response,
        tool_use_id: input.tool_call_id,
      });
      break;
    }
    case 'post_agent': {
      if (input.parent_session_id) break;
      runHook('summarize', { ...base, last_assistant_message: input.response_text || '' });
      break;
    }
    case 'session_end': {
      runHook('session-end', { ...base, reason: input.reason });
      break;
    }
    default:
      log(`unknown event ${event}`);
  }
}

try { main(); } catch (e) { log(`bridge error: ${e && e.stack || e}`); }
process.exit(0);
