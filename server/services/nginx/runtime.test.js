const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createNginxRuntime } = require('./runtime');
const { createNginxStore } = require('./routeStore');
const { EXPORT_FORMAT, EXPORT_VERSION } = require('./runtime');

const SEED = [
  { path: "/teacher", note: "信科官网首页", targets: [{ id: "t1", label: "local", proxyPass: "http://127.0.0.1:4567", referer: "" }], headers: { httpVersion: true, host: true, upgrade: true, connection: true }, others: [] },
  { path: "/api/", note: "", targets: [{ id: "t1", label: "remote", proxyPass: "https://a.example.com/api/", referer: "https://a.example.com/" }], headers: { httpVersion: true, host: false, upgrade: true, connection: true }, others: [] },
];

const seed = (runtime, routes = SEED) => runtime.importPayload({ format: EXPORT_FORMAT, version: EXPORT_VERSION, routes, variables: [] });

const FIXTURE = [
  'http {',
  '  server {',
  '    listen 18080;',
  '    # 信科官网首页',
  '    location /teacher {',
  '      proxy_pass http://host.docker.internal:4567;',
  '      proxy_http_version 1.1;',
  '      proxy_set_header Host $host;',
  '    }',
  '    location /api/ {',
  '      # proxy_pass https://xk.epubedu.com/api/;',
  '      proxy_pass https://aiedu.epubedu.com/api/;',
  '    }',
  '  }',
  '}',
].join('\n');

const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devdock-rt-'));
  const routesDir = path.join(root, 'routes');
  fs.mkdirSync(routesDir, { recursive: true });
  const store = createNginxStore({ statePath: path.join(root, 'state.json'), routesDir });
  const state = store.load();
  state.nginx.routesDir = routesDir;
  state.nginx.prefixDir = root;
  store.save(state);

  const calls = [];
  const controller = {
    status: () => ({ installed: true, running: false, pid: 0, port: state.nginx.port }),
    writeConfig: () => {
      calls.push('writeConfig');
      const confPath = path.join(root, 'nginx.conf');
      fs.writeFileSync(confPath, 'generated');
      return { confPath };
    },
    test: async () => { calls.push('test'); return { ok: true }; },
    reload: async () => { calls.push('reload'); return { ok: true }; },
    start: async () => { calls.push('start'); return { ok: true }; },
    stop: async () => { calls.push('stop'); return { ok: true }; },
  };

  return { root, routesDir, store, controller, calls, runtime: createNginxRuntime({ store, controller }) };
};

test('overview 按存储顺序返回路由与状态', () => {
  const { runtime } = setup();
  seed(runtime);
  const view = runtime.overview();
  assert.equal(view.routes.length, 2);
  // 顺序由界面拖拽决定，不再按路径排序
  assert.deepEqual(view.routes.map((r) => r.path), ['/teacher', '/api/']);
  assert.equal(view.status.installed, true);
  assert.deepEqual(view.conflicts, []);
});



test('目标增删与切换写入状态', () => {
  const { runtime } = setup();
  seed(runtime);
  const id = runtime.overview().routes[0].id;

  runtime.addTarget(id, { label: '同事联调', proxyPass: 'http://192.168.1.5:8107', referer: '' });
  const withTarget = runtime.overview().routes.find((r) => r.id === id);
  assert.equal(withTarget.targets.length, 2);

  const newTargetId = withTarget.targets[1].id;
  runtime.setActiveTarget(id, newTargetId);
  assert.equal(runtime.overview().routes.find((r) => r.id === id).activeTargetId, newTargetId);

  runtime.removeTarget(id, newTargetId);
  const afterRemove = runtime.overview().routes.find((r) => r.id === id);
  assert.equal(afterRemove.targets.length, 1);
  assert.notEqual(afterRemove.activeTargetId, newTargetId);
});

test('apply 写配置并同步全部路由文件', async () => {
  const { runtime, routesDir, calls } = setup();
  seed(runtime);

  const result = await runtime.apply();
  assert.equal(calls.includes('writeConfig'), true);
  assert.equal(result.written.length, 2);
  const files = fs.readdirSync(routesDir).filter((name) => name.endsWith('.conf'));
  assert.equal(files.length, 2);
  // nginx 未运行时不校验也不重载
  assert.equal(result.running, false);
  assert.equal(calls.includes('reload'), false);
});

test('nginx 运行中时 apply 会校验并重载', async () => {
  const { runtime, controller, calls } = setup();
  seed(runtime);
  controller.status = () => ({ installed: true, running: true, pid: 1, port: 18080 });

  const result = await runtime.apply();
  assert.equal(result.running, true);
  assert.equal(result.tested, true);
  assert.equal(result.reloaded, true);
  assert.equal(result.error, '');
  assert.equal(calls.includes('test'), true);
  assert.equal(calls.includes('reload'), true);
});

test('校验失败时 apply 不重载并返回错误', async () => {
  const { runtime, controller, calls } = setup();
  seed(runtime);
  controller.status = () => ({ installed: true, running: true, pid: 1, port: 18080 });
  controller.test = async () => { calls.push('test'); return { ok: false, error: 'bad config' }; };

  const result = await runtime.apply();
  assert.equal(result.tested, false);
  assert.equal(result.reloaded, false);
  assert.equal(result.error, 'bad config');
  assert.equal(calls.includes('reload'), false);
});

test('removeRoute 删除路由', () => {
  const { runtime } = setup();
  seed(runtime);
  const id = runtime.overview().routes[0].id;
  runtime.removeRoute(id);
  assert.equal(runtime.overview().routes.length, 1);
});

test('冲突文件在 overview 中暴露，overwrite 可覆盖', () => {
  const { runtime, routesDir } = setup();
  seed(runtime);
  runtime.apply();
  const routes = runtime.overview().routes;
  const file = path.join(routesDir, routes[0].id + '.conf');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\n# 手工修改\n');

  const view = runtime.overview();
  assert.equal(view.conflicts.length, 1);

  runtime.resolveConflict(routes[0].id, 'overwrite');
  assert.equal(runtime.overview().conflicts.length, 0);
});

test('restart 先停后启', async () => {
  const { runtime, calls } = setup();
  await runtime.restart();
  assert.deepEqual(calls.filter((c) => c === 'stop' || c === 'start'), ['stop', 'start']);
});

test('reorderRoutes 按传入顺序重排并持久化', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devdock-order-'));
  const { createNginxStore } = require('./routeStore');
  const { createNginxRuntime } = require('./runtime');

  const store = createNginxStore({
    statePath: path.join(dir, 'nginx.json'),
    routesDir: path.join(dir, 'routes'),
    prefixDir: dir,
    logDir: path.join(dir, 'logs'),
  });
  const runtime = createNginxRuntime({ store, controller: { ensureConfig: () => {}, status: () => ({}) } });

  store.save({
    version: 1,
    nginx: { port: 18080, prefixDir: dir, routesDir: path.join(dir, 'routes'), logDir: path.join(dir, 'logs'), variables: [] },
    routes: [
      { id: 'a', path: '/a', kind: 'proxy', targets: [{ id: 't1', proxyPass: 'http://127.0.0.1:1' }], activeTargetId: 't1' },
      { id: 'b', path: '/b', kind: 'proxy', targets: [{ id: 't2', proxyPass: 'http://127.0.0.1:2' }], activeTargetId: 't2' },
      { id: 'c', path: '/c', kind: 'proxy', targets: [{ id: 't3', proxyPass: 'http://127.0.0.1:3' }], activeTargetId: 't3' },
    ],
  });

  runtime.reorderRoutes(['c', 'a', 'b']);
  assert.deepEqual(runtime.overview().routes.map((item) => item.id), ['c', 'a', 'b']);

  // 未列出的路由按原顺序附在末尾
  runtime.reorderRoutes(['b']);
  assert.deepEqual(runtime.overview().routes.map((item) => item.id), ['b', 'c', 'a']);

  fs.rmSync(dir, { recursive: true, force: true });
});


test('新增路由时拒绝重复路径', () => {
  const { runtime } = setup();
  seed(runtime);
  const existing = runtime.overview().routes[0].path;
  assert.throws(
    () => runtime.upsertRoute({ path: existing, kind: 'proxy', targets: [{ id: 't1', proxyPass: 'http://127.0.0.1:1' }], activeTargetId: 't1' }),
    /已存在/
  );
  assert.equal(runtime.overview().routes.length, 2);
});

test('编辑路由时保留自身路径不算重复', () => {
  const { runtime } = setup();
  seed(runtime);
  const route = runtime.overview().routes[0];
  const saved = runtime.upsertRoute({ ...route, note: '改个备注' });
  assert.equal(saved.note, '改个备注');
  assert.equal(runtime.overview().routes.length, 2);
});

test('导入时拒绝重复路径', () => {
  const { runtime } = setup();
  const result = runtime.importPayload({
    format: 'devdock-nginx',
    version: 1,
    routes: [
      { path: '/dup', targets: [{ id: 'a', proxyPass: 'http://127.0.0.1:1' }] },
      { path: '/dup', targets: [{ id: 'b', proxyPass: 'http://127.0.0.1:2' }] },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /重复路径/);
});
