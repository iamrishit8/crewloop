import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { addDecision, addLesson, MAX_LESSONS, relevantLessons } from '../src/runtime/memory.js';
import { project } from './helpers.js';

const read = (root: string, file = 'learning.md') => readFileSync(join(root, file), 'utf8');

test('merges a repeated lesson and counts it', () => {
  const root = project({ 'learning.md': '# Lessons\n\nMy own note.\n' });
  addLesson(root, 'dates', 'Parse dates as UTC before comparing them');
  addLesson(root, 'dates', 'Parse the dates as UTC before comparing');
  expect(read(root)).toBe('# Lessons\n\nMy own note.\n\n- [dates] Parse dates as UTC before comparing them (x2)\n');
});

test('never merges opposite advice', () => {
  const root = project();
  addLesson(root, 'db', 'Cache the database connection between requests');
  addLesson(root, 'db', 'Do not cache the database connection between requests');
  expect(read(root).match(/^- /gm)).toHaveLength(2);
});

test('stays under the limit, keeping repeated and new lessons', () => {
  const root = project();
  addLesson(root, 'keep', 'alpha bravo charlie');
  addLesson(root, 'keep', 'alpha bravo charlie');
  for (let i = 0; i < MAX_LESSONS + 5; i++) addLesson(root, `area${i}`, `unique${i} thing${i}`);
  const text = read(root);
  expect(text.match(/^- \[/gm)).toHaveLength(MAX_LESSONS);
  expect(text).toContain('alpha bravo charlie (x2)');
  expect(text).toContain(`unique${MAX_LESSONS + 4} `);
  expect(text).not.toContain('unique0 ');
});

test('cannot be tricked into writing extra lines', () => {
  const root = project();
  addLesson(root, 'a]\n## x', 'first\n- [b] second');
  expect(read(root).match(/^(- |## )/gm)).toHaveLength(1);
});

test('returns only lessons that match the task', () => {
  const root = project();
  addLesson(root, 'auth', 'Compare tokens in constant time');
  addLesson(root, 'dates', 'Parse timestamps as UTC');
  addLesson(root, 'css', 'Prefer logical properties');
  expect(relevantLessons(root, 'Fix the auth middleware')).toEqual(['- [auth] Compare tokens in constant time']);
  expect(relevantLessons(root, 'Parse the UTC timestamp')).toEqual(['- [dates] Parse timestamps as UTC']);
  expect(relevantLessons(root, 'Rename a button')).toEqual([]);
});

test('appends decisions without rewriting earlier ones', () => {
  const root = project({ 'decisions.md': '# Ours\r\n\r\nold\r\n' });
  addDecision(root, 'Use SQLite', 'One file, no server');
  expect(read(root, 'decisions.md')).toMatch(/^# Ours\r\n\r\nold\r\n\r\n## \d{4}-\d\d-\d\d: Use SQLite\r\n\r\nOne file, no server\r\n$/);
});
