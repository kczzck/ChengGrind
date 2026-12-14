/* ChengGrind · PWA（Safari「添加到主屏幕」/ 普通标签页）浏览器适配层
 * ------------------------------------------------------------------
 * 这是 iOS 原生版 ios/ios-bridge.js 的浏览器替代品：没有任何原生桥、
 * 没有代理服务器、没有远端日志。必须在 app.js 之前加载（app.js 末尾同步调 boot()）。
 *
 * 提供的东西：
 *   1) 存储  window.CGPWAStore  —— IndexedDB 持久化 + 同步内存镜像（Store.get 保持同步）
 *   2) 导出  window.CGPWAExport —— 系统分享面板（存到「文件」）或浏览器下载
 *   3) 版式  html.pwa 类 / --safe-* 安全区 / --kb 键盘高度（沿用 app.js 的 syncKbd）
 *   4) 离线  sw.js 注册（只缓存外壳，不碰 AI 请求）
 *   5) 诊断  window.CGPWA.info()
 *
 * 为什么存储要 IndexedDB + 内存镜像：
 *   app.js 里所有读取都是同步的（Store.get），恢复备份 / 清空数据后还会立刻
 *   location.reload()。localStorage 同步但容量只有 ~5MB，装不下大题库；
 *   IndexedDB 容量大但异步。折中：启动时一次性把 IDB 读进内存镜像，之后
 *   读走内存（同步、零等待），写同时更新内存并排队落盘；需要在 reload 前
 *   确保落盘的地方（恢复备份 / 清空）显式 await Store.flushAsync()。
 */
(function () {
  'use strict';
  var W = window, D = document;
  var VERSION = '2.6.3-pwa.1';

  var IS_STANDALONE = false;
  try {
    IS_STANDALONE = !!(W.navigator.standalone ||
      (W.matchMedia && W.matchMedia('(display-mode: standalone)').matches) ||
      (W.matchMedia && W.matchMedia('(display-mode: fullscreen)').matches));
  } catch (e) {}

  function toastSafe(msg) {
    try { if (typeof W.toast === 'function') W.toast(msg); } catch (e) {}
  }

  /* ================================================================
   * 0) 平台标记：Safari 标签页和主屏幕窗口共用同一套版式
   * ================================================================ */
  try { D.documentElement.classList.add('pwa'); } catch (e) {}

  /* ================================================================
   * 1) 存储：IndexedDB + 同步内存镜像
   * ================================================================ */
  var DB_NAME = 'chenggrind_pwa';
  var DB_VERSION = 1;
  var OS = 'kv';

  var mode = 'idb';               // idb | local | memory
  var db = null;
  var loaded = false;
  var mirror = Object.create(null);   // key -> string（唯一真源）
  var preWrites = Object.create(null); // 预载完成前的写入，落地后覆盖镜像
  var chain = Promise.resolve();       // 串行写队列
  var lastError = '';
  var quotaWarned = false;

  function idbOpen() {
    return new Promise(function (resolve, reject) {
      if (!W.indexedDB) { reject(new Error('no indexedDB')); return; }
      var req;
      try { req = W.indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains(OS)) d.createObjectStore(OS);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('idb open failed')); };
      req.onblocked = function () { reject(new Error('idb blocked')); };
    });
  }

  function idbGetAll(d) {
    return new Promise(function (resolve, reject) {
      var tx, st, out = {};
      try {
        tx = d.transaction(OS, 'readonly');
        st = tx.objectStore(OS);
      } catch (e) { reject(e); return; }
      var rk = st.openKeyCursor();
      rk.onsuccess = function () {
        var c = rk.result;
        if (!c) return;
        var key = c.key;
        var rv = st.get(key);
        rv.onsuccess = function () {
          if (typeof rv.result === 'string') out[key] = rv.result;
          c.continue();
        };
      };
      tx.oncomplete = function () { resolve(out); };
      tx.onerror = function () { reject(tx.error || new Error('idb read failed')); };
      tx.onabort = function () { reject(tx.error || new Error('idb read aborted')); };
    });
  }

  function idbWrite(d, k, v) {
    return new Promise(function (resolve, reject) {
      var tx;
      try { tx = d.transaction(OS, 'readwrite'); } catch (e) { reject(e); return; }
      var st = tx.objectStore(OS);
      try {
        if (v === null) st.delete(k); else st.put(v, k);
      } catch (e) { reject(e); return; }
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { reject(tx.error || new Error('idb write failed')); };
      tx.onabort = function () { reject(tx.error || new Error('idb write aborted')); };
    });
  }

  /* 旧版（浏览器预览 / Android 版同源）留下的 localStorage 数据搬进 IDB，成功后删掉省配额 */
  function migrateFromLocal(d) {
    var moved = {};
    var keys = [];
    try {
      for (var i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
    } catch (e) { return Promise.resolve(moved); }
    keys.forEach(function (k) {
      if (!k || (k.indexOf('chenggrind_') !== 0 && k.indexOf('shiroha_') !== 0)) return;
      if (mirror[k] !== undefined) return;                 // IDB 已有，最权威
      var v = '';
      try { v = localStorage.getItem(k) || ''; } catch (e) { return; }
      if (!v) return;
      mirror[k] = v; moved[k] = v;
    });
    var names = Object.keys(moved);
    if (!names.length) return Promise.resolve(moved);
    return names.reduce(function (p, k) {
      return p.then(function () { return idbWrite(d, k, moved[k]); });
    }, Promise.resolve()).then(function () {
      names.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
      return moved;
    }, function () { return {}; });   // 迁移失败不算致命：镜像里已经有值
  }

  function handleErr(e, k) {
    var name = (e && (e.name || (e.target && e.target.error && e.target.error.name))) || '';
    var msg = (e && e.message) || String(e || '');
    if (/Quota/i.test(name) || /quota/i.test(msg)) {
      lastError = 'quota';
      if (!quotaWarned) { quotaWarned = true; toastSafe('存储空间不足，最近的作答可能没写进本机'); }
      return;
    }
    lastError = (name || msg || 'write failed').slice(0, 120);
  }

  function persist(k, v) {
    if (mode !== 'idb' || !db) return;
    chain = chain.then(function () { return idbWrite(db, k, v); })
      .catch(function (e) { handleErr(e, k); });
  }

  var readyResolve;
  var READY = new Promise(function (r) { readyResolve = r; });

  function fallbackLocal(reason) {
    // IDB 不可用（极老内核 / 存储被禁）：退回 localStorage，容量约 5MB，大题库可能存不下
    mode = 'local';
    lastError = String(reason || 'idb unavailable').slice(0, 120);
  }

  function preload() {
    if (!W.indexedDB) { fallbackLocal('no indexedDB'); loaded = true; readyResolve(false); return Promise.resolve(false); }
    return idbOpen().then(function (d) {
      db = d;
      return idbGetAll(d).then(function (all) {
        for (var k in all) mirror[k] = all[k];
        return migrateFromLocal(d);
      });
    }).then(function () {
      loaded = true;
      applyPreWrites();
      readyResolve(true);
      return true;
    }).catch(function (e) {
      fallbackLocal(e && e.message);
      loaded = true;
      applyPreWrites();
      readyResolve(false);
      return false;
    });
  }

  function applyPreWrites() {
    var keys = Object.keys(preWrites);
    if (!keys.length) return;
    keys.forEach(function (k) {
      var v = preWrites[k];
      if (v === null) delete mirror[k]; else mirror[k] = v;
      persist(k, v);
    });
    preWrites = Object.create(null);
  }

  var Store = {
    get mode() { return mode; },
    get lastError() { return lastError; },
    get ready() { return loaded; },

    /** app.js 的 Store.init() 会调用；真正的预载在脚本解析时就开始了 */
    init: function () { if (!loaded) preload(); },

    get: function (k) {
      if (mode === 'local') {
        try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
      }
      var v = mirror[k];
      return (v === undefined || v === null) ? '' : String(v);
    },

    set: function (k, v) {
      var s = (v === undefined || v === null) ? '' : String(v);
      if (mode === 'local') {
        try { localStorage.setItem(k, s); return true; }
        catch (e) { handleErr(e, k); return false; }
      }
      if (!loaded) preWrites[k] = s;
      mirror[k] = s;
      persist(k, s);
      return true;   // 内存已生效；落盘失败会通过 lastError / toast 提示
    },

    del: function (k) {
      if (mode === 'local') { try { localStorage.removeItem(k); } catch (e) {} return; }
      if (!loaded) preWrites[k] = null;
      delete mirror[k];
      persist(k, null);
    },

    /** 等所有排队写入落盘。reload / 清空数据前必须 await 这个 */
    flush: function () { return chain.catch(function () {}); },

    keys: function () { return Object.keys(mirror); },

    info: function () { return { mode: mode, db: !!db, loaded: loaded, lastError: lastError, keys: Object.keys(mirror).length }; }
  };

  W.CGPWAStore = Store;
  W.__CG_STORE_READY = READY;

  // 生命周期：切后台 / 关闭 / bfcache 冻结前把队列推完（通常早就写完了，这里只是兜底）
  function lifecycleFlush() {
    if (!loaded) return;
    // 在 pagehide 里 IDB 事务一般能提交；app.js 自己也会在这两个事件里 flushSave()
    try { Store.flush(); } catch (e) {}
  }
  W.addEventListener('pagehide', lifecycleFlush);
  W.addEventListener('beforeunload', lifecycleFlush);
  D.addEventListener('visibilitychange', function () {
    if (D.visibilityState === 'hidden') lifecycleFlush();
  });
  D.addEventListener('freeze', lifecycleFlush);

  // 立刻开跑预载（脚本在 body 末尾，DOM 已就绪）
  preload();

  /* ================================================================
   * 2) 导出：系统分享面板（可「存储到文件」）→ 浏览器下载 → 失败上报
   *    返回 Promise<{ok:true,where} | {ok:false,cancelled:true} | {ok:false,msg}>
   * ================================================================ */
  function download(name, txt) {
    return new Promise(function (resolve) {
      var url = '';
      try {
        var blob = new Blob([txt], { type: 'application/json' });
        url = URL.createObjectURL(blob);
        var a = D.createElement('a');
        a.href = url;
        a.download = name;
        a.rel = 'noopener';
        a.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        D.body.appendChild(a);
        a.click();
        // Safari 需要晚点 revoke，否则下载会被中断
        setTimeout(function () {
          try { a.parentNode && a.parentNode.removeChild(a); } catch (e) {}
          try { URL.revokeObjectURL(url); } catch (e) {}
        }, 8000);
        resolve({ ok: true, where: 'Safari 下载项 / 文件 App' });
      } catch (e) {
        resolve({ ok: false, msg: (e && e.message) ? e.message : String(e) });
      }
    });
  }

  function exportFile(name, txt) {
    var file = null;
    try { file = new File([txt], name, { type: 'application/json' }); } catch (e) { file = null; }

    // 分享面板：iOS 上是最稳的「存进文件 App」通道（主屏幕窗口里下载偶尔会被拦）
    if (file && W.navigator && typeof W.navigator.share === 'function') {
      var can = true;
      try { can = !W.navigator.canShare || W.navigator.canShare({ files: [file] }); } catch (e) { can = false; }
      if (can) {
        return W.navigator.share({ files: [file], title: name }).then(function () {
          return { ok: true, where: '分享面板（可「存储到文件」）' };
        }, function (err) {
          var n = (err && err.name) || '';
          if (n === 'AbortError') return { ok: false, cancelled: true };
          // NotAllowedError（没有用户手势）/ 其它异常 → 退化成下载
          return download(name, txt);
        });
      }
    }
    return download(name, txt);
  }

  W.CGPWAExport = exportFile;

  /* ================================================================
   * 3) 版式：安全区 + 键盘高度（app.js 的 syncKbd 会读 window.__KB）
   * ================================================================ */
  function probeInsets() {
    var d = D.createElement('div');
    d.setAttribute('aria-hidden', 'true');
    d.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
      'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
    D.documentElement.appendChild(d);
    var cs = W.getComputedStyle(d);
    var r = {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0
    };
    if (d.parentNode) d.parentNode.removeChild(d);
    return r;
  }

  function applyInsets() {
    var env = probeInsets();
    var root = D.documentElement;
    root.style.setProperty('--safe-top', env.top + 'px');
    root.style.setProperty('--safe-bottom', env.bottom + 'px');
    root.style.setProperty('--safe-left', env.left + 'px');
    root.style.setProperty('--safe-right', env.right + 'px');
    var tb = D.querySelector('.tabbar');
    if (tb) root.style.setProperty('--tabh', tb.offsetHeight + 'px');
  }

  function isEditable(el) {
    if (!el) return false;
    var t = (el.tagName || '').toLowerCase();
    return t === 'textarea' || t === 'input' || el.isContentEditable === true;
  }

  var vhBase = W.innerHeight;
  var focused = false;
  var kbTimer = null;

  function syncKb() {
    var vv = W.visualViewport;
    var kb = 0;
    if (vv && focused) kb = Math.round(Math.max(0, W.innerHeight - vv.height - (vv.offsetTop || 0)));
    W.__KB = kb > 120 ? kb : 0;
    try { if (typeof W.syncKbd === 'function') W.syncKbd(); } catch (e) {}
    if (W.__KB > 0) scrollFocusedIntoView();
  }

  function onKbSignal() {
    if (kbTimer) clearTimeout(kbTimer);
    kbTimer = setTimeout(syncKb, 40);
  }

  function scrollFocusedIntoView() {
    setTimeout(function () {
      var el = D.activeElement;
      if (!isEditable(el)) return;
      var list = el.closest ? el.closest('.chat-list') : null;
      if (list) { list.scrollTop = list.scrollHeight; return; }
      try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
    }, 260);
  }

  function installLayout() {
    applyInsets();
    [60, 300, 800].forEach(function (t) { setTimeout(applyInsets, t); });
    if (W.visualViewport) {
      W.visualViewport.addEventListener('resize', onKbSignal);
      W.visualViewport.addEventListener('scroll', onKbSignal);
    }
    W.addEventListener('resize', function () {
      vhBase = Math.max(vhBase, W.innerHeight);
      applyInsets();
      onKbSignal();
    });
    W.addEventListener('orientationchange', function () {
      setTimeout(function () { vhBase = W.innerHeight; applyInsets(); onKbSignal(); }, 280);
    });
    D.addEventListener('focusin', function (ev) { focused = isEditable(ev.target); onKbSignal(); });
    D.addEventListener('focusout', function () {
      setTimeout(function () {
        focused = isEditable(D.activeElement);
        if (!focused) { W.__KB = 0; syncKb(); }
      }, 40);
    });
  }
  installLayout();

  /* ================================================================
   * 4) Service Worker：只缓存外壳（HTML/CSS/JS/图标），AI 请求永不进缓存
   *    file:// 或非安全上下文注册会抛错，静默忽略（页面本体照常可用）
   * ================================================================ */
  var swState = 'unsupported';
  function registerSW() {
    if (!('serviceWorker' in W.navigator)) { swState = 'unsupported'; return; }
    var secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!secure) { swState = 'insecure'; return; }
    var url;
    try { url = new URL('sw.js', D.baseURI).href; } catch (e) { swState = 'error'; return; }
    // 状态说明：installing → registered（激活成功）/ error（预缓存缺文件等导致安装失败，
    // 此时浏览器不会留下半套缓存，页面按未受控方式继续工作）
    function watchWorker(worker) {
      if (!worker) return;
      worker.addEventListener('statechange', function () {
        if (worker.state === 'activated') { swState = 'registered'; }
        else if (worker.state === 'redundant') { swState = 'error'; }
      });
    }

    W.navigator.serviceWorker.register(url, { scope: './' }).then(function (reg) {
      swState = (reg.active && !reg.installing && !reg.waiting) ? 'registered' : 'installing';
      watchWorker(reg.installing);
      watchWorker(reg.waiting);
      if (reg.active) watchWorker(reg.active);
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        watchWorker(nw);
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && W.navigator.serviceWorker.controller) {
            toastSafe('新版本已下载，下次打开生效');
          }
        });
      });
    }, function () { swState = 'error'; });
  }
  if (D.readyState === 'complete') registerSW();
  else W.addEventListener('load', registerSW);

  /* ================================================================
   * 5) 网络状态提示（AI 需要联网；刷题本身离线可用）
   * ================================================================ */
  W.addEventListener('offline', function () { toastSafe('已离线：刷题照常，AI 暂不可用'); });

  /* ================================================================
   * 6) 诊断信息（README / 自测脚本用，不含任何密钥）
   * ================================================================ */
  W.CGPWA = {
    version: VERSION,
    standalone: IS_STANDALONE,
    info: function () {
      return {
        version: VERSION,
        standalone: IS_STANDALONE,
        mode: mode,
        db: !!db,
        loaded: loaded,
        sw: swState,
        lastError: lastError,
        keys: Store.keys(),
        kb: W.__KB || 0
      };
    }
  };
})();