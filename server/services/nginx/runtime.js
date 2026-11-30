const { parseNginxConfig, slugify } = require('./parser');
const { locationToRoute } = require('./generator');
const { createNginxStore } = require('./routeStore');
const { createNginxController } = require('./controller');
const { findMissingVariables } = require('./variables');
const { buildDefaultHttpBody } = require('./configBuilder');

const EXPORT_FORMAT = 'devdock-nginx';
const EXPORT_VERSION = 1;

const createNginxRuntime = (options = {}) => {
  const store = options.store || createNginxStore();
  const controller = options.controller || createNginxController({ store });

  const state = () => store.load();
  const save = (next) => store.save(next);

  const overview = () => {
    const current = state();
    if (controller.ensureConfig) controller.ensureConfig();
    const status = controller.status();
    const scan = store.scan();
    const variables = (current.nginx && current.nginx.variables) || [];
    return {
      state: current,
      // 全局配置弹框未自定义时用它预填
      defaultHttpConfig: buildDefaultHttpBody((current && current.nginx) || {}),
      status,
      // 按存储顺序返回，顺序由用户在界面上拖拽决定
      routes: current.routes || [],
      conflicts: scan.edited.map((item) => ({ id: item.id, path: item.path })),
      untracked: scan.untracked,
      variables,
      missingVariables: findMissingVariables(current.routes || [], variables),
    };
  };

  const findRoute = (current, id) => (current.routes || []).find((item) => item.id === id) || null;

  // 新建路由时由后端生成 id，避免前端各自造 id 造成冲突
  const makeRouteId = (current, route) => {
    const base = slugify(route.path || 'route');
    const used = new Set((current.routes || []).map((item) => item.id));
    if (!used.has(base)) return base;
    let index = 2;
    while (used.has(base + '-' + index)) index += 1;
    return base + '-' + index;
  };

  const upsertRoute = (route) => {
    const current = state();
    const routes = Array.isArray(current.routes) ? current.routes : [];
    if (!route.id) route = { ...route, id: makeRouteId(current, route) };
    const index = routes.findIndex((item) => item.id === route.id);

    // nginx 不允许两条 location 使用同一路径，重复时直接拒绝，
    // 否则会先落库、再由 nginx 报 duplicate location
    const path = String(route.path || '').trim();
    const duplicated = routes.find((item) => item.id !== route.id && String(item.path || '').trim() === path);
    if (duplicated) {
      throw new Error(`路径「${path}」已存在（路由 ${duplicated.id}），不能重复添加`);
    }

    if (index >= 0) routes[index] = { ...routes[index], ...route };
    else routes.push(route);
    save({ ...current, routes });
    return route;
  };

  // 按传入的 id 顺序重排路由；未出现的路由按原相对顺序附在末尾
  const reorderRoutes = (orderedIds) => {
    const current = state();
    const routes = Array.isArray(current.routes) ? current.routes : [];
    const byId = new Map(routes.map((route) => [route.id, route]));
    const next = [];

    for (const id of Array.isArray(orderedIds) ? orderedIds : []) {
      const route = byId.get(id);
      if (!route) continue;
      next.push(route);
      byId.delete(id);
    }
    for (const route of routes) {
      if (byId.has(route.id)) next.push(route);
    }

    save({ ...current, routes: next });
    return next;
  };

  const removeRoute = (id) => {
    const current = state();
    const routes = (current.routes || []).filter((item) => item.id !== id);
    save({ ...current, routes });
    return routes.length !== (current.routes || []).length;
  };


  const setActiveTarget = (routeId, targetId) => {
    const current = state();
    const route = findRoute(current, routeId);
    if (!route) return null;
    if (!(route.targets || []).some((item) => item.id === targetId)) return null;
    route.activeTargetId = targetId;
    save(current);
    return route;
  };

  const addTarget = (routeId, target) => {
    const current = state();
    const route = findRoute(current, routeId);
    if (!route) return null;
    const id = target.id || 'target-' + Date.now().toString(36);
    route.targets = [...(route.targets || []), { ...target, id }];
    if (!route.activeTargetId) route.activeTargetId = id;
    save(current);
    return route;
  };

  const removeTarget = (routeId, targetId) => {
    const current = state();
    const route = findRoute(current, routeId);
    if (!route) return null;
    const targets = (route.targets || []).filter((item) => item.id !== targetId);
    if (targets.length === (route.targets || []).length) return null;
    route.targets = targets;
    if (route.activeTargetId === targetId) route.activeTargetId = targets[0] ? targets[0].id : '';
    save(current);
    return route;
  };

  // 导出：固定格式标识与版本，结构不符的文件在导入时会被拒绝
  const exportPayload = () => {
    const current = state();
    const nginx = (current && current.nginx) || {};
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      // 端口与全局配置一并导出，换机器导入后不用重配
      settings: {
        port: nginx.port,
        customHttp: nginx.customHttp || '',
      },
      variables: nginx.variables || [],
      routes: current.routes || [],
    };
  };

  const validateImportPayload = (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '文件内容不是有效的 JSON 对象';
    if (payload.format !== EXPORT_FORMAT) return 'format 字段必须是 ' + EXPORT_FORMAT;
    if (Number(payload.version) !== EXPORT_VERSION) return '不支持的版本：' + String(payload.version);
    if (!Array.isArray(payload.routes)) return 'routes 字段必须是数组';
    if (payload.variables != null && !Array.isArray(payload.variables)) return 'variables 字段必须是数组';
    if (payload.settings != null && (typeof payload.settings !== 'object' || Array.isArray(payload.settings))) {
      return 'settings 字段必须是对象';
    }

    const seenPaths = new Set();
    for (const route of payload.routes) {
      if (!route || typeof route !== 'object') return '存在无效的路由条目';
      if (typeof route.path !== 'string' || !route.path.trim()) return '存在缺少 path 的路由条目';
      const path = route.path.trim();
      if (seenPaths.has(path)) return '存在重复路径：' + path;
      seenPaths.add(path);
      if (!Array.isArray(route.targets)) return '路由 ' + route.path + ' 缺少 targets 数组';
      for (const target of route.targets) {
        if (!target || typeof target.proxyPass !== 'string') return '路由 ' + route.path + ' 存在缺少 proxyPass 的目标';
      }
    }
    return '';
  };

  // 导入：整体覆盖现有路由与变量
  const importPayload = (payload) => {
    const error = validateImportPayload(payload);
    if (error) return { ok: false, error };

    const current = state();
    const routes = payload.routes.map((route, index) => ({
      id: route.id || slugify(route.path) + '-' + (index + 1),
      path: route.path,
      note: route.note || '',
      kind: route.kind === 'raw' ? 'raw' : 'proxy',
      activeTargetId: route.activeTargetId || (route.targets[0] && route.targets[0].id) || '',
      targets: route.targets,
      headers: {
        httpVersion: Boolean(route.headers && route.headers.httpVersion),
        host: Boolean(route.headers && route.headers.host),
        upgrade: Boolean(route.headers && route.headers.upgrade),
        connection: Boolean(route.headers && route.headers.connection),
      },
      others: Array.isArray(route.others) ? route.others : [],
      rawBody: route.rawBody || '',
      managed: true,
    }));

    const incoming = payload.settings && typeof payload.settings === 'object' ? payload.settings : {};
    const incomingPort = Number(incoming.port);
    const nextNginx = {
      ...current.nginx,
      variables: payload.variables || [],
    };
    if (Number.isInteger(incomingPort) && incomingPort > 0 && incomingPort < 65536) {
      nextNginx.port = incomingPort;
    }
    if (typeof incoming.customHttp === 'string') {
      nextNginx.customHttp = incoming.customHttp;
    }

    save({ ...current, nginx: nextNginx, routes });

    return { ok: true, imported: routes.length, variables: (payload.variables || []).length };
  };

  // 把状态落到磁盘：写配置 + 同步路由文件
  // 写盘后必须重载，否则 nginx 仍在用内存里的旧配置，界面上的改动不会生效
  const apply = async (options2 = {}) => {
    const current = state();
    const { confPath } = controller.writeConfig();
    const result = store.sync(current, { force: options2.force || [] });

    const running = controller.status().running;
    let tested = false;
    let reloaded = false;
    let error = '';

    if (running) {
      // 先校验再重载，避免把坏配置推上去
      const testResult = await controller.test();
      tested = Boolean(testResult.ok);
      if (!testResult.ok) {
        error = testResult.error || '配置校验失败';
      } else {
        const reloadResult = await controller.reload();
        reloaded = Boolean(reloadResult.ok);
        if (!reloadResult.ok) error = reloadResult.error || '重载失败';
      }
    }

    return { confPath, ...result, running, tested, reloaded, error };
  };

  const validate = () => controller.test();
  const reload = () => controller.reload();
  const start = () => controller.start();
  const stop = () => controller.stop();
  const restart = async () => {
    await controller.stop();
    return controller.start();
  };

  // 冲突处理：overwrite 覆盖，adopt 转成用户自定义（移除标记），skip 保持
  const resolveConflict = (id, action) => {
    const current = state();
    const route = findRoute(current, id);
    const filePath = require('path').join(current.nginx.routesDir, id + '.conf');

    if (action === 'overwrite') {
      if (route) store.writeRoute(route);
      return { ok: true, action };
    }
    if (action === 'adopt') {
      const { HEADER_MARK } = require('./routeStore');
      if (require('fs').existsSync(filePath)) {
        const text = require('fs').readFileSync(filePath, 'utf8');
        require('fs').writeFileSync(filePath, text.split('\n').filter((line) => !line.startsWith(HEADER_MARK) && !/^#\s*(id|hash):/.test(line)).join('\n'));
      }
      removeRoute(id);
      return { ok: true, action };
    }
    return { ok: true, action: 'skip' };
  };

  return {
    store,
    controller,
    overview,
    exportPayload,
    importPayload,
    validateImportPayload,
    upsertRoute,
    removeRoute,
    reorderRoutes,
    setActiveTarget,
    addTarget,
    removeTarget,
    apply,
    validate,
    reload,
    start,
    stop,
    restart,
    resolveConflict,
  };
};

module.exports = { createNginxRuntime, EXPORT_FORMAT, EXPORT_VERSION };
