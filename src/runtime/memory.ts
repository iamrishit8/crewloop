/**
 * learning.md and decisions.md. Scripts write and search them, so no model has to
 * read the whole file. Lines that aren't lessons are left exactly as they are.
 */
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_LESSONS = 40;
const MAX_LENGTH = 200;
const LESSON = /^- \[([^\]]{1,30})\] (.+?)(?: \(x(\d+)\))?\s*$/;
const NEGATION = /\b(not|no|never|without|avoid|don't|doesn't|isn't|can't)\b/i;
const COMMON = new Set('the and for with that this from when then than are was were its into use using add code file test tests should must can not'.split(' '));

interface Lesson {
  area: string;
  text: string;
  count: number;
}

const parse = (line: string): Lesson | undefined => {
  const match = LESSON.exec(line);
  return match ? { area: match[1]!, text: match[2]!, count: Number(match[3] ?? 1) } : undefined;
};

const format = ({ area, text, count }: Lesson) => `- [${area}] ${text}${count > 1 ? ` (x${count})` : ''}`;

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !COMMON.has(w))
      .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)),
  );

const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;

/** Same advice in slightly different words. Opposite advice never matches. */
function repeats(a: Lesson, b: Lesson): boolean {
  if (a.area.toLowerCase() !== b.area.toLowerCase() || NEGATION.test(a.text) !== NEGATION.test(b.text)) return false;
  const [x, y] = [words(a.text), words(b.text)];
  const shared = overlap(x, y);
  return shared / (x.size + y.size - shared || 1) >= 0.7;
}

/** Returns false when there was nothing usable to record. */
export function addLesson(root: string, area: string, text: string): boolean {
  const clean = (value: string, max: number) => value.replace(/[\s[\]]+/g, ' ').trim().slice(0, max);
  const lesson = { area: clean(area, 30) || 'general', text: clean(text, MAX_LENGTH), count: 1 };
  const file = join(root, 'learning.md');
  if (!lesson.text || (existsSync(file) && lstatSync(file).isSymbolicLink())) return false;

  const current = existsSync(file) ? readFileSync(file, 'utf8') : '# Lessons\n';
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const lines = current.replace(/(\r?\n)+$/, '').split(/\r?\n/);

  const same = lines.findIndex((line) => {
    const other = parse(line);
    return other && repeats(other, lesson);
  });
  if (same >= 0) {
    const other = parse(lines[same]!)!;
    lines[same] = format({ ...other, count: other.count + 1 });
  } else {
    if (!parse(lines.at(-1)!)) lines.push('');
    lines.push(format(lesson));
  }

  // Over the limit, drop the least repeated, oldest first. Never the one just added.
  for (;;) {
    const found = lines.flatMap((line, at) => {
      const other = parse(line);
      return other ? [{ at, count: other.count }] : [];
    });
    if (found.length <= MAX_LESSONS) break;
    const [weakest] = found.slice(0, -1).sort((a, b) => a.count - b.count || a.at - b.at);
    lines.splice(weakest!.at, 1);
  }
  writeFileSync(file, lines.join(eol) + eol);
  return true;
}

/** The few lessons that share words with the task. */
export function relevantLessons(root: string, task: string, limit = 5): string[] {
  const file = join(root, 'learning.md');
  if (!existsSync(file)) return [];
  const wanted = words(task);
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .flatMap((line) => {
      const lesson = parse(line);
      if (!lesson) return [];
      const area = overlap(words(lesson.area), wanted) ? 3 : 0;
      return [{ lesson, score: area + overlap(words(lesson.text), wanted) }];
    })
    .filter((found) => found.score >= 2)
    .sort((a, b) => b.score - a.score || b.lesson.count - a.lesson.count)
    .slice(0, limit)
    .map(({ lesson }) => format(lesson));
}

export function addDecision(root: string, title: string, why: string): void {
  const file = join(root, 'decisions.md');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '# Decisions\n';
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const line = (value: string) => value.replace(/\s+/g, ' ').trim();
  const entry = ['', `## ${new Date().toISOString().slice(0, 10)}: ${line(title)}`, '', line(why), ''].join(eol);
  writeFileSync(file, current.replace(/(\r?\n)+$/, eol) + entry);
}
