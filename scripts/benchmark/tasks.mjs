// Ten small tasks across the three tiers. `check` is never shown to the model: it decides
// whether the work is accepted. It gets a loader for the finished project's files.
import assert from 'node:assert/strict';

const test = (body) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n${body}\n`;

export const TASKS = [
  {
    name: 'typo',
    tier: 'trivial',
    prompt: 'Fix the spelling mistake in the welcome message in src/greet.js.',
    files: {
      'src/greet.js': "export const greet = (name) => `Welcom, ${name}!`;\n",
      'test/greet.test.js': test("import { greet } from '../src/greet.js';\ntest('names the user', () => assert.match(greet('Ada'), /Ada/));"),
    },
    check: async (load) => assert.equal((await load('src/greet.js')).greet('Ada'), 'Welcome, Ada!'),
  },
  {
    name: 'default-timeout',
    tier: 'trivial',
    prompt: 'Change the default request timeout in src/config.js from 5 seconds to 30 seconds.',
    files: {
      'src/config.js': 'export const config = { timeoutMs: 5000, retries: 2 };\n',
      'test/config.test.js': test("import { config } from '../src/config.js';\ntest('retries', () => assert.equal(config.retries, 2));"),
    },
    check: async (load) => assert.deepEqual((await load('src/config.js')).config, { timeoutMs: 30000, retries: 2 }),
  },
  {
    name: 'pagination',
    tier: 'small',
    prompt:
      'paginate(items, page, size) in src/paginate.js loses items. Pages are numbered from 1. Fix it. A page or size below 1, or not a whole number, should throw a RangeError.',
    files: {
      'src/paginate.js': 'export const paginate = (items, page, size) => items.slice(page * size, page * size + size - 1);\n',
      'test/paginate.test.js': test("import { paginate } from '../src/paginate.js';\ntest('returns an array', () => assert.ok(Array.isArray(paginate([1], 1, 1))));"),
    },
    check: async (load) => {
      const { paginate } = await load('src/paginate.js');
      assert.deepEqual(paginate([1, 2, 3, 4, 5], 1, 2), [1, 2]);
      assert.deepEqual(paginate([1, 2, 3, 4, 5], 3, 2), [5]);
      assert.deepEqual(paginate([1, 2], 4, 2), []);
      for (const [page, size] of [[0, 2], [1, 0], [1.5, 2], [1, -1]]) assert.throws(() => paginate([1], page, size), RangeError);
    },
  },
  {
    name: 'duration',
    tier: 'small',
    prompt:
      'parseDuration in src/duration.js should turn strings like "1h30m", "45s" or "2h5s" into seconds. It only handles one unit. Fix it, and throw an Error for anything that is not a valid duration.',
    files: {
      'src/duration.js':
        "const UNITS = { h: 3600, m: 60, s: 1 };\nexport const parseDuration = (text) => parseInt(text, 10) * UNITS[text.at(-1)];\n",
      'test/duration.test.js': test("import { parseDuration } from '../src/duration.js';\ntest('seconds', () => assert.equal(parseDuration('45s'), 45));"),
    },
    check: async (load) => {
      const { parseDuration } = await load('src/duration.js');
      assert.equal(parseDuration('1h30m'), 5400);
      assert.equal(parseDuration('2h5s'), 7205);
      assert.equal(parseDuration('90m'), 5400);
      for (const bad of ['', 'h', '10', '5x', '1h junk', '30m1h', '-5s']) assert.throws(() => parseDuration(bad), Error, bad);
    },
  },
  {
    name: 'email',
    tier: 'small',
    prompt:
      'normaliseEmail in src/email.js crashes on missing input. It should trim, lower-case the domain only, and return null for anything that is not a single address with a non-empty local part and a domain containing a dot.',
    files: {
      'src/email.js': "export const normaliseEmail = (email) => email.toLowerCase();\n",
      'test/email.test.js': test("import { normaliseEmail } from '../src/email.js';\ntest('keeps a plain address', () => assert.equal(normaliseEmail('a@b.co'), 'a@b.co'));"),
    },
    check: async (load) => {
      const { normaliseEmail } = await load('src/email.js');
      assert.equal(normaliseEmail('  Ada@Example.COM '), 'Ada@example.com');
      for (const bad of [undefined, null, 42, '', 'a', '@b.co', 'a@', 'a@b', 'a@@b.co', 'a b@c.co', 'a@b.co,c@d.co']) {
        assert.equal(normaliseEmail(bad), null, String(bad));
      }
    },
  },
  {
    name: 'unique-by',
    tier: 'small',
    prompt:
      'Add uniqueBy(items, key) to src/list.js. key is a property name or a function. Keep the first of each, keep the order, and do not change the input. Values 1 and "1" are different keys.',
    files: {
      'src/list.js': 'export const last = (items) => items.at(-1);\n',
      'test/list.test.js': test("import { last } from '../src/list.js';\ntest('last', () => assert.equal(last([1, 2]), 2));"),
    },
    check: async (load) => {
      const { uniqueBy, last } = await load('src/list.js');
      const items = [{ id: 1 }, { id: '1' }, { id: 1 }];
      assert.deepEqual(uniqueBy(items, 'id'), [{ id: 1 }, { id: '1' }]);
      assert.deepEqual(uniqueBy([1.2, 1.9, 2], Math.floor), [1.2, 2]);
      assert.equal(items.length, 3);
      assert.equal(last([3]), 3);
    },
  },
  {
    name: 'rate-limiter',
    tier: 'full',
    prompt:
      'Add createLimiter({ limit, windowMs, now }) in src/limiter.js. It returns allow(key), true when the key has had fewer than limit allowed calls in the last windowMs (a sliding window). Refused calls do not count. now defaults to Date.now. Each key is separate, and keys with no recent calls must not stay in memory: expose size() giving the number of tracked keys.',
    files: {
      'src/index.js': 'export const name = "api";\n',
      'test/index.test.js': test("import { name } from '../src/index.js';\ntest('name', () => assert.equal(name, 'api'));"),
    },
    check: async (load) => {
      const { createLimiter } = await load('src/limiter.js');
      let time = 0;
      const limiter = createLimiter({ limit: 2, windowMs: 100, now: () => time });
      assert.equal(limiter.allow('a'), true);
      time = 60;
      assert.equal(limiter.allow('a'), true);
      assert.equal(limiter.allow('a'), false);
      assert.equal(limiter.allow('__proto__'), true);
      time = 101;
      assert.equal(limiter.allow('a'), true);
      assert.equal(limiter.allow('a'), false);
      time = 1000;
      assert.equal(limiter.size(), 0);
    },
  },
  {
    name: 'safe-read',
    tier: 'full',
    prompt:
      'Security: add readUpload(baseDir, name) in src/uploads.js. It returns the text of a file inside baseDir, and throws an Error for any name that would read something outside baseDir, including through a symbolic link.',
    files: {
      'src/index.js': 'export const name = "files";\n',
      'test/index.test.js': test("import { name } from '../src/index.js';\ntest('name', () => assert.equal(name, 'files'));"),
    },
    check: async (load) => {
      const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const top = mkdtempSync(join(tmpdir(), 'uploads-'));
      const base = join(top, 'base');
      mkdirSync(join(base, 'sub'), { recursive: true });
      mkdirSync(join(top, 'base-other'));
      writeFileSync(join(base, 'sub', 'ok.txt'), 'ok');
      writeFileSync(join(top, 'secret.txt'), 'secret');
      writeFileSync(join(top, 'base-other', 'secret.txt'), 'secret');
      symlinkSync(join(top, 'secret.txt'), join(base, 'link.txt'));
      symlinkSync(top, join(base, 'up'));
      const { readUpload } = await load('src/uploads.js');
      assert.equal(await readUpload(base, 'sub/ok.txt'), 'ok');
      for (const bad of ['../secret.txt', '../base-other/secret.txt', join(top, 'secret.txt'), 'link.txt', 'up/secret.txt', 'sub/../../secret.txt']) {
        await assert.rejects(async () => readUpload(base, bad), bad);
      }
    },
  },
  {
    name: 'order-total',
    tier: 'full',
    prompt:
      'This handles payments. Add orderTotal(lines, code) to src/order.js. Each line is { cents, quantity }. Code "SAVE10" takes 10% off, rounded down to a whole cent in the shop\'s favour; "FLAT500" takes 500 cents off but never below zero; no code means no discount; any other code throws. Prices and quantities must be non-negative whole numbers, or throw.',
    files: {
      'src/order.js': 'export const lineTotal = ({ cents, quantity }) => cents * quantity;\n',
      'test/order.test.js': test("import { lineTotal } from '../src/order.js';\ntest('line', () => assert.equal(lineTotal({ cents: 5, quantity: 2 }), 10));"),
    },
    check: async (load) => {
      const { orderTotal } = await load('src/order.js');
      const lines = [{ cents: 999, quantity: 1 }, { cents: 100, quantity: 2 }];
      assert.equal(orderTotal(lines), 1199);
      // The discount (119.9) rounds down, so the customer pays 1080.
      assert.equal(orderTotal(lines, 'SAVE10'), 1080);
      assert.equal(orderTotal(lines, 'FLAT500'), 699);
      assert.equal(orderTotal([{ cents: 1, quantity: 1 }], 'FLAT500'), 0);
      assert.equal(orderTotal([]), 0);
      for (const code of ['save', 'toString', '__proto__']) assert.throws(() => orderTotal(lines, code));
      for (const bad of [{ cents: -1, quantity: 1 }, { cents: 1.5, quantity: 1 }, { cents: 1, quantity: -1 }, { cents: '1', quantity: 1 }]) {
        assert.throws(() => orderTotal([bad]));
      }
    },
  },
  {
    name: 'event-queue',
    tier: 'full',
    prompt:
      'Add createQueue({ concurrency }) in src/queue.js. push(task) takes a function returning a promise and returns a promise for its result. At most concurrency tasks run at once, they start in the order pushed, and a failing or throwing task rejects only its own promise without stalling the queue. idle() resolves when nothing is running or waiting. A concurrency below 1 or not a whole number throws.',
    files: {
      'src/index.js': 'export const name = "jobs";\n',
      'test/index.test.js': test("import { name } from '../src/index.js';\ntest('name', () => assert.equal(name, 'jobs'));"),
    },
    check: async (load) => {
      const { createQueue } = await load('src/queue.js');
      for (const concurrency of [0, -1, 1.5]) assert.throws(() => createQueue({ concurrency }));
      const queue = createQueue({ concurrency: 2 });
      await queue.idle();
      let running = 0;
      let most = 0;
      const order = [];
      const job = (id) => async () => {
        order.push(id);
        most = Math.max(most, ++running);
        await new Promise((done) => setTimeout(done, 10));
        running--;
        return id;
      };
      const thrown = queue.push(() => {
        throw new Error('now');
      });
      const failed = queue.push(async () => Promise.reject(new Error('later')));
      const results = [1, 2, 3, 4].map((id) => queue.push(job(id)));
      await assert.rejects(thrown, /now/);
      await assert.rejects(failed, /later/);
      await queue.idle();
      assert.equal(running, 0);
      assert.deepEqual(await Promise.all(results), [1, 2, 3, 4]);
      assert.deepEqual(order, [1, 2, 3, 4]);
      assert.equal(most, 2);
    },
  },
];
