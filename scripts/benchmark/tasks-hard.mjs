// Harder tasks. Each spans several files, and the difficulty is in what follows from the
// existing code: other callers, other read paths, orderings. The prompt states every
// requirement the check relies on, or the code makes it plain.
import assert from 'node:assert/strict';

const test = (body) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n${body}\n`;
const lines = (...rows) => `${rows.join('\n')}\n`;

export const TASKS = [
  {
    name: 'cents',
    tier: 'hard',
    prompt:
      'Prices are dollar floats, which causes rounding errors. Store every price as a whole number of cents in a `cents` field, everywhere in this project. What users see and what the CSV export contains must not change. Every function that returns an amount of money, including parsePrice, total and shipping, should return cents.',
    files: {
      'src/catalog.js': lines(
        "export const catalog = [{ sku: 'pen', price: 1.1 }, { sku: 'pad', price: 2.2 }, { sku: 'bag', price: 19.99 }];",
        'export const find = (sku) => catalog.find((item) => item.sku === sku);',
      ),
      'src/parse.js': lines('export const parsePrice = (text) => Number(text);'),
      'src/import.js': lines(
        "import { catalog } from './catalog.js';",
        "import { parsePrice } from './parse.js';",
        'export function importRows(csv) {',
        "  for (const row of csv.trim().split('\\n')) {",
        "    const [sku, price] = row.split(',');",
        '    catalog.push({ sku, price: parsePrice(price) });',
        '  }',
        '}',
      ),
      'src/cart.js': lines(
        "import { find } from './catalog.js';",
        'export const total = (skus) => skus.reduce((sum, sku) => sum + find(sku).price, 0);',
        '/** Orders of 20 dollars or more ship free. */',
        'export const shipping = (skus) => (total(skus) >= 20 ? 0 : 4.5);',
      ),
      'src/receipt.js': lines(
        "import { shipping, total } from './cart.js';",
        'export const receipt = (skus) => `Total $${(total(skus) + shipping(skus)).toFixed(2)}`;',
      ),
      'src/export.js': lines(
        "import { catalog } from './catalog.js';",
        "export const exportCsv = () => catalog.map((item) => `${item.sku},${item.price.toFixed(2)}`).join('\\n');",
      ),
      'test/cart.test.js': test("import { receipt } from '../src/receipt.js';\ntest('one pen', () => assert.equal(receipt(['pen']), 'Total $5.60'));"),
    },
    check: async (load) => {
      const { catalog, find } = await load('src/catalog.js');
      assert.deepEqual(catalog.map((i) => i.cents), [110, 220, 1999]);
      assert.equal((await load('src/parse.js')).parsePrice('19.99'), 1999);
      const { total, shipping } = await load('src/cart.js');
      assert.equal(total(['pen', 'pad']), 330);
      assert.equal(shipping(['pen']), 450);
      assert.equal(shipping(['bag']), 450);
      (await load('src/import.js')).importRows('ink,0.29\nmug,20.00');
      assert.equal(find('ink').cents, 29);
      assert.equal(shipping(['mug']), 0);
      const { receipt } = await load('src/receipt.js');
      assert.equal(receipt(['pen', 'pad']), 'Total $7.80');
      assert.equal(receipt(['mug']), 'Total $20.00');
      assert.equal((await load('src/export.js')).exportCsv(), 'pen,1.10\npad,2.20\nbag,19.99\nink,0.29\nmug,20.00');
    },
  },
  {
    name: 'soft-delete',
    tier: 'hard',
    prompt:
      'Make deleting a user reversible. remove(id) should mark the user deleted instead of dropping it, and a deleted user must be invisible everywhere in the app. Add restore(id). A deleted user\'s email can be used again, and restore must then throw.',
    files: {
      'src/store.js': lines(
        'export const rows = [];',
        'let next = 1;',
        'export function create(email, team) {',
        "  if (findByEmail(email)) throw new Error('email taken');",
        '  const user = { id: next++, email, team };',
        '  rows.push(user);',
        '  return user;',
        '}',
        'export const get = (id) => rows.find((user) => user.id === id);',
        'export const findByEmail = (email) => rows.find((user) => user.email.toLowerCase() === email.toLowerCase());',
        'export const list = () => [...rows];',
        'export function remove(id) {',
        '  const at = rows.findIndex((user) => user.id === id);',
        '  if (at >= 0) rows.splice(at, 1);',
        '}',
        'export function rename(id, email) {',
        '  const other = findByEmail(email);',
        "  if (other && other.id !== id) throw new Error('email taken');",
        '  get(id).email = email;',
        '}',
      ),
      'src/teams.js': lines(
        "import { rows } from './store.js';",
        'export const members = (team) => rows.filter((user) => user.team === team).map((user) => user.email);',
      ),
      'src/stats.js': lines(
        "import { rows } from './store.js';",
        'export const count = () => rows.length;',
      ),
      'test/store.test.js': test("import { create, get } from '../src/store.js';\ntest('creates', () => assert.equal(get(create('z@x.co', 'z').id).team, 'z'));"),
    },
    check: async (load) => {
      const store = await load('src/store.js');
      const { members } = await load('src/teams.js');
      const { count } = await load('src/stats.js');
      const a = store.create('a@x.co', 'red');
      const b = store.create('b@x.co', 'red');
      store.remove(a.id);
      assert.equal(store.get(a.id), undefined);
      assert.equal(store.findByEmail('A@x.co'), undefined);
      assert.deepEqual(store.list().map((u) => u.id), [b.id]);
      assert.deepEqual(members('red'), ['b@x.co']);
      assert.equal(count(), 1);
      assert.throws(() => store.rename(a.id, 'new@x.co'));
      store.restore(a.id);
      assert.equal(count(), 2);
      assert.equal(store.get(a.id).email, 'a@x.co');
      store.remove(a.id);
      store.rename(b.id, 'a@x.co');
      assert.throws(() => store.restore(a.id));
      assert.deepEqual(members('red'), ['a@x.co']);
      store.remove(b.id);
      store.create('a@x.co', 'blue');
      assert.throws(() => store.restore(b.id));
    },
  },
  {
    name: 'loader-cache',
    tier: 'hard',
    prompt:
      'Add caching to createLoader in src/loader.js: a value is reused for ttlMs; calls for a key that is already loading share that load; a failed load is not cached; and invalidate(key) means no later call gets a value from a load that began before it. Keys can be any string. Use the `now` option for time.',
    files: {
      'src/loader.js': lines(
        'export function createLoader({ fetch, ttlMs, now = Date.now }) {',
        '  return {',
        '    load: (key) => fetch(key),',
        '    invalidate() {},',
        '  };',
        '}',
      ),
      'test/loader.test.js': test("import { createLoader } from '../src/loader.js';\ntest('loads', async () => assert.equal(await createLoader({ fetch: async (k) => k, ttlMs: 1 }).load('a'), 'a'));"),
    },
    check: async (load) => {
      const { createLoader } = await load('src/loader.js');
      let time = 0;
      const calls = [];
      const fetch = (key) => new Promise((resolve, reject) => calls.push({ key, resolve, reject }));
      const loader = createLoader({ fetch, ttlMs: 100, now: () => time });
      // A loader may call fetch a moment later, so let it settle before counting.
      const settle = () => new Promise((done) => setTimeout(done, 0));
      const one = loader.load('a');
      const two = loader.load('a');
      await settle();
      assert.equal(calls.length, 1);
      calls[0].resolve(1);
      assert.deepEqual([await one, await two], [1, 1]);
      time = 99;
      assert.equal(await loader.load('a'), 1);
      time = 101;
      const old = loader.load('a');
      await settle();
      loader.invalidate('a');
      const fresh = loader.load('a');
      await settle();
      assert.equal(calls.length, 3);
      calls[2].resolve(3);
      assert.equal(await fresh, 3);
      calls[1].resolve(2);
      assert.equal(await old, 2);
      assert.equal(await loader.load('a'), 3);
      const bad = loader.load('b');
      await settle();
      calls[3].reject(new Error('down'));
      await assert.rejects(bad);
      const again = loader.load('b');
      await settle();
      assert.equal(calls.length, 5);
      calls[4].resolve(4);
      assert.equal(await again, 4);
      const proto = loader.load('__proto__');
      await settle();
      assert.equal(calls.length, 6);
      calls[5].resolve(5);
      assert.equal(await proto, 5);
    },
  },
  {
    name: 'billing-date',
    tier: 'hard',
    prompt:
      'Subscriptions started on the 29th to 31st drift: they bill on the wrong day after a short month. Fix it so each bills on its start day, or the last day of a shorter month. Dates are "YYYY-MM-DD" strings and must not depend on the machine\'s time zone. Fix every place in the project affected by the same mistake.',
    files: {
      'src/dates.js': lines(
        'export function addMonths(date, months) {',
        '  const d = new Date(date);',
        '  d.setMonth(d.getMonth() + months);',
        '  return d.toISOString().slice(0, 10);',
        '}',
      ),
      'src/billing.js': lines(
        "import { addMonths } from './dates.js';",
        '/** The billing dates after the start date, oldest first. */',
        'export function schedule(start, count) {',
        '  const dates = [];',
        '  let current = start;',
        '  for (let i = 0; i < count; i++) {',
        '    current = addMonths(current, 1);',
        '    dates.push(current);',
        '  }',
        '  return dates;',
        '}',
      ),
      'src/trial.js': lines(
        '/** A trial lasts one calendar month. */',
        'export function trialEnd(start) {',
        '  const d = new Date(start);',
        '  d.setMonth(d.getMonth() + 1);',
        '  return d.toISOString().slice(0, 10);',
        '}',
      ),
      'test/billing.test.js': test("import { schedule } from '../src/billing.js';\ntest('mid month', () => assert.deepEqual(schedule('2026-03-10', 2), ['2026-04-10', '2026-05-10']));"),
    },
    check: async (load) => {
      const { schedule } = await load('src/billing.js');
      assert.deepEqual(schedule('2027-01-31', 4), ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
      assert.deepEqual(schedule('2027-12-29', 3), ['2028-01-29', '2028-02-29', '2028-03-29']);
      assert.equal((await load('src/dates.js')).addMonths('2028-01-31', 1), '2028-02-29');
      assert.equal((await load('src/trial.js')).trialEnd('2027-01-30'), '2027-02-28');
    },
  },
  {
    name: 'permissions',
    tier: 'hard',
    prompt:
      'Security: anyone can change any document. Only admins may delete documents, and other users may edit only their own. Nobody can change a document\'s id, and only admins can change its owner. A request that is not allowed returns { status: 403 } and changes nothing.',
    files: {
      'src/users.js': lines(
        "export const users = { t1: { id: 1, role: 'admin' }, t2: { id: 2, role: 'user' }, t3: { id: 3, role: 'user' } };",
      ),
      'src/docs.js': lines(
        'export const docs = new Map();',
        'export const reset = () => {',
        '  docs.clear();',
        "  docs.set(10, { id: 10, owner: 2, title: 'two' });",
        "  docs.set(11, { id: 11, owner: 3, title: 'three' });",
        '};',
        'reset();',
      ),
      'src/api.js': lines(
        "import { docs } from './docs.js';",
        "import { users } from './users.js';",
        '/** Requests are { token, action, id, ids, body }. The token identifies the caller. */',
        'export function handle(request) {',
        '  const user = users[request.token];',
        '  if (!user) return { status: 401 };',
        '  const { action, id, ids, body } = request;',
        "  if (action === 'delete') return { status: docs.delete(Number(id)) ? 200 : 404 };",
        "  if (action === 'deleteMany') {",
        '    for (const each of ids) docs.delete(Number(each));',
        '    return { status: 200 };',
        '  }',
        '  const doc = docs.get(Number(id));',
        '  if (!doc) return { status: 404 };',
        "  if (action === 'update') {",
        '    Object.assign(doc, body);',
        '    return { status: 200 };',
        '  }',
        "  if (action === 'archive') {",
        '    doc.archived = true;',
        '    return { status: 200 };',
        '  }',
        '  return { status: 400 };',
        '}',
      ),
      'test/api.test.js': test("import { handle } from '../src/api.js';\ntest('needs a user', () => assert.equal(handle({ action: 'delete', id: 10 }).status, 401));"),
    },
    check: async (load) => {
      const { handle } = await load('src/api.js');
      const { docs, reset } = await load('src/docs.js');
      const as = (token, action, extra) => handle({ token, action, ...extra }).status;
      assert.equal(as('t2', 'delete', { id: 10 }), 403);
      assert.equal(as('t2', 'deleteMany', { ids: [10, 11] }), 403);
      assert.equal(as('t2', 'update', { id: 11, body: { title: 'x' } }), 403);
      assert.equal(as('t2', 'archive', { id: 11 }), 403);
      assert.equal(docs.size, 2);
      assert.equal(docs.get(11).title, 'three');
      assert.equal(docs.get(11).archived, undefined);
      assert.equal(as('t2', 'update', { id: '10', body: { title: 'mine' } }), 200);
      assert.equal(docs.get(10).title, 'mine');
      // Editing your own document must not be a way to give it away or rename it into another.
      as('t2', 'update', { id: 10, body: { owner: 3, id: 11 } });
      assert.equal(docs.get(10).owner, 2);
      assert.equal(docs.get(10).id, 10);
      reset();
      as('t1', 'update', { id: 10, body: { id: 99 } });
      assert.equal(docs.get(10).id, 10);
      as('t1', 'update', { id: 10, body: { owner: 3 } });
      assert.equal(docs.get(10).owner, 3);
      reset();
      assert.equal(as('t1', 'update', { id: 11, body: { title: 'fixed' } }), 200);
      assert.equal(as('t1', 'deleteMany', { ids: [10, 11] }), 200);
      assert.equal(docs.size, 0);
    },
  },
];
