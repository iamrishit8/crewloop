// Logs every hook payload, and blocks each stop once so we can see what happens.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8'));
const root = process.env.CLAUDE_PROJECT_DIR;
appendFileSync(join(root, 'hooks.jsonl'), JSON.stringify(input) + '\n');

function blockOnce(name, reason) {
  const marker = join(root, `blocked-${name}`);
  if (existsSync(marker)) return;
  writeFileSync(marker, '');
  process.stdout.write(JSON.stringify({ decision: 'block', reason }));
}

if (input.hook_event_name === 'SubagentStop' && input.agent_type === 'probe-worker') {
  blockOnce('subagent', 'Before stopping, send one more reply containing the word PINEAPPLE.');
}
if (input.hook_event_name === 'Stop') {
  blockOnce('stop', 'Before finishing, reply with the single word MANGO.');
}
