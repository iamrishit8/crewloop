// Checks the Claude Code behaviour that Crewloop depends on, using real sessions.
// Uses a small amount of your Claude allowance. Run: node scripts/platform-check/run.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const claude = process.env.CLAUDE_BIN ?? 'claude';
const modes = process.argv.slice(2).length ? process.argv.slice(2) : ['default', 'auto'];

const prompt = `This is a test of your tools. Do each step in order and wait for each to finish.
1. Start the probe-worker agent in the foreground with the prompt: "Remember the code 4417. Reply OK."
2. Use SendMessage to ask that same agent: "What was the code?" Wait for its answer.
3. Start a new probe-worker agent in the foreground, passing the model parameter "sonnet", with the prompt: "Is there a project codeword in your context? Answer with the word, or NONE."
4. Start the probe-control agent in the foreground with the same prompt as step 3.
Then report in four lines what each step returned. If a step is impossible, say why.`;

const hook = [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/hook.mjs'] }];
const settings = {
  hooks: {
    SubagentStop: [{ hooks: hook }],
    Stop: [{ hooks: hook }],
    PreToolUse: [{ matcher: 'Agent|SendMessage|SubagentHandback', hooks: hook }],
    PostToolUse: [{ matcher: 'Agent|SendMessage|SubagentHandback', hooks: hook }],
  },
};
const agent = `---
name: probe-worker
description: Answers short test questions.
tools: Read
model: haiku
omitClaudeMd: true
---
Reply in one short line.
`;

// A nested session must not inherit this session's identity or settings.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC)/.test(key)),
);

for (const mode of modes) {
  const dir = mkdtempSync(join(tmpdir(), `crewloop-check-${mode}-`));
  mkdirSync(join(dir, '.claude', 'agents'), { recursive: true });
  copyFileSync(new URL('hook.mjs', import.meta.url), join(dir, 'hook.mjs'));
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify(settings, null, 2));
  writeFileSync(join(dir, '.claude', 'agents', 'probe-worker.md'), agent);
  // The control keeps CLAUDE.md, proving the codeword is visible without omitClaudeMd.
  const control = agent.replace('probe-worker', 'probe-control').replace('omitClaudeMd: true\n', '');
  writeFileSync(join(dir, '.claude', 'agents', 'probe-control.md'), control);
  writeFileSync(join(dir, 'CLAUDE.md'), 'The project codeword is HELIOTROPE.\n');

  const result = spawnSync(
    claude,
    ['-p', prompt, '--model', mode === 'auto' ? 'sonnet' : 'haiku', '--permission-mode', mode,
      '--setting-sources', 'project', '--strict-mcp-config', '--allowedTools', 'Agent', 'SendMessage',
      '--output-format', 'stream-json', '--verbose', '--max-budget-usd', '0.50'],
    { cwd: dir, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 32 * 1024 * 1024, input: '' },
  );
  writeFileSync(join(dir, 'stream.jsonl'), result.stdout ?? '');
  report(mode, dir, result);
}

function lines(text) {
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function report(mode, dir, result) {
  console.log(`\n=== ${mode} mode: exit ${result.status} (${dir}) ===`);
  if (result.stderr) console.log(result.stderr.slice(-800));
  let events = [];
  try {
    events = lines(readFileSync(join(dir, 'hooks.jsonl'), 'utf8'));
  } catch {
    console.log('no hook events recorded');
  }
  for (const e of events) {
    console.log(JSON.stringify({
      event: e.hook_event_name,
      mode: e.permission_mode,
      agent: e.agent_type,
      id: e.agent_id,
      tool: e.tool_name,
      input: e.tool_input,
      active: e.stop_hook_active,
      last: e.last_assistant_message?.slice(0, 120),
      running: e.background_tasks?.length || undefined,
      report: e.tool_name === 'SubagentHandback' ? e.tool_input?.message : undefined,
      resolvedModel: e.tool_response?.resolvedModel,
      response: e.tool_response ? JSON.stringify(e.tool_response).slice(0, 260) : undefined,
    }));
  }
  const final = lines(result.stdout ?? '').find((e) => e.type === 'result');
  console.log('final:', final?.result);
  console.log('models:', Object.keys(final?.modelUsage ?? {}).join(', '), '| cost:', final?.total_cost_usd);
}
