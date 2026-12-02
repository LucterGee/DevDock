const test = require('node:test');
const assert = require('node:assert/strict');

const { createReportStore, emptyState } = require('./reportStore');

const makeStore = (initial = null, maxReports) => {
  let state = initial ? JSON.parse(JSON.stringify(initial)) : emptyState();
  const store = createReportStore({
    read: async () => state,
    write: async (next) => { state = next; },
    ...(maxReports ? { maxReports } : {})
  });
  return { store, snapshot: () => state };
};

test('保存汇报时补全 id、createdAt 和默认标题', async () => {
  const { store } = makeStore();
  const saved = await store.saveReport({ startDate: '2026-11-24', endDate: '2026-11-28', markdown: '# 汇报' });
  assert.match(saved.id, /^[0-9a-f-]{36}$/);
  assert.ok(saved.createdAt);
  assert.equal(saved.title, '2026-11-24 ~ 2026-11-28');
  assert.equal(saved.markdown, '# 汇报');
});

test('显式标题优先于默认日期区间', async () => {
  const { store } = makeStore();
  const saved = await store.saveReport({ startDate: '2026-11-24', endDate: '2026-11-28', title: '第 48 周', markdown: 'x' });
  assert.equal(saved.title, '第 48 周');
});

test('同 id 保存覆盖原记录，不新增', async () => {
  const { store, snapshot } = makeStore();
  const first = await store.saveReport({ startDate: '2026-11-24', endDate: '2026-11-28', markdown: 'a' });
  await store.saveReport({ ...first, markdown: 'b' });
  assert.equal(snapshot().reports.length, 1);
  assert.equal((await store.getReport(first.id)).markdown, 'b');
});

test('覆盖同一条时保留原始创建时间', async () => {
  const { store } = makeStore();
  const first = await store.saveReport({ createdAt: '2026-11-01T00:00:00.000Z', markdown: 'a' });
  const updated = await store.saveReport({ id: first.id, markdown: 'b' });
  assert.equal(updated.createdAt, '2026-11-01T00:00:00.000Z');
  assert.equal(updated.markdown, 'b');
});

test('列表只返回元数据，不包含正文', async () => {
  const { store } = makeStore();
  await store.saveReport({ startDate: '2026-11-24', endDate: '2026-11-28', markdown: '# 很长的正文' });
  const [item] = await store.listReports();
  assert.equal(item.markdown, undefined);
  assert.equal(item.title, '2026-11-24 ~ 2026-11-28');
});

test('按创建时间倒序排列', async () => {
  const { store } = makeStore();
  await store.saveReport({ createdAt: '2026-11-01T00:00:00.000Z', markdown: 'old' });
  await store.saveReport({ createdAt: '2026-11-20T00:00:00.000Z', markdown: 'new' });
  const list = await store.listReports();
  assert.deepEqual(list.map((item) => item.createdAt), ['2026-11-20T00:00:00.000Z', '2026-11-01T00:00:00.000Z']);
});

test('超过上限时丢弃最旧的记录', async () => {
  const { store, snapshot } = makeStore(null, 2);
  await store.saveReport({ createdAt: '2026-11-01T00:00:00.000Z', markdown: '1' });
  await store.saveReport({ createdAt: '2026-11-02T00:00:00.000Z', markdown: '2' });
  await store.saveReport({ createdAt: '2026-11-03T00:00:00.000Z', markdown: '3' });
  assert.equal(snapshot().reports.length, 2);
  assert.deepEqual((await store.listReports()).map((item) => item.markdown === undefined), [true, true]);
});

test('删除汇报返回是否命中', async () => {
  const { store, snapshot } = makeStore();
  const saved = await store.saveReport({ markdown: 'x' });
  assert.equal(await store.removeReport(saved.id), true);
  assert.equal(snapshot().reports.length, 0);
  assert.equal(await store.removeReport(saved.id), false);
});

test('老记录没有 title 和 meta 时按日期区间补齐', async () => {
  const { store } = makeStore({
    version: 1, repositories: [], identities: [],
    reports: [{ id: 'r1', createdAt: '2026-11-01T00:00:00.000Z', startDate: '2026-10-26', endDate: '2026-11-01', markdown: 'legacy' }]
  });
  const [item] = await store.listReports();
  assert.equal(item.title, '2026-10-26 ~ 2026-11-01');
  assert.deepEqual(item.meta, { authorNames: [], commitCount: 0, repositories: [] });
});

test('保存仓库与作者配置不会清空汇报历史', async () => {
  const { store, snapshot } = makeStore();
  await store.saveReport({ markdown: 'keep' });
  await store.saveConfig({ repositories: [{ id: 'repo', name: 'demo', path: '/tmp/demo' }], identities: [{ name: 'alk', emails: [] }] });
  assert.equal(snapshot().reports.length, 1);
  assert.equal(snapshot().repositories.length, 1);
});
