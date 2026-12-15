/* ChengGrind · PWA Service Worker
 * ------------------------------------------------------------------
 * 只缓存「外壳」：HTML / CSS / 本地 JS / 图标 / manifest。
 * 绝不缓存：
 *   · 任何非 GET 请求（AI 的 POST /chat/completions 直接透传）
 *   · 任何跨域请求（AI 接口、GitHub 等一律走网络，离线时由页面自己报错）
 *   · 带 Authorization 头的请求
 * 作用域 = sw.js 所在目录（相对注册，scope './'），不会越界到别的应用。
 *
 * 改了任何外壳文件（html/css/js/图标）都要把 CACHE 版本号 +1，
 * 否则老缓存会被继续使用。app.js / css 的 ?v= 只是为了穿过 Safari 的 HTTP 缓存，
 * 真正决定离线内容的是这里的 CACHE 名字。
 */
'use strict';

/* 缓存名一律带自己的前缀：activate 只按这个前缀清理，同源其它应用的缓存不碰 */
const CACHE_PREFIX = 'chenggrind-shell-';
const CACHE = CACHE_PREFIX + 'v2.7.1-1';

/* 预缓存清单：一律用相对路径（随部署目录走），不带 ?v= 查询串 */
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles.css',
  './study.css',
  './pwa.css',
  './banks.js',
  './pwa-bridge.js',
  './app.js',
  './plan.js',
  './reading.js',
  './memo.js',
  './insights.js',
  './study2.js',
  './compare.js',
  './sync.js',
  './icons/icon-32.png',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

/* 明确不缓存的路径特征（AI 接口 / 备份上传之类） */
const NEVER = [/\/chat\/completions(\?|$)/i, /\/completions(\?|$)/i, /\/v1\/[a-z]/i];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      // addAll 是原子的：任一资源失败就整体 reject —— 宁可不装，也不要留半套缓存。
      // 半套缓存最坑：页面能开、app.js 可能缺，用户以为「App 坏了」，还查不到原因。
      // 失败后 install 失败，浏览器下次打开会重试；旧的完整缓存（如果有）继续服务。
      await cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })));
    } catch (e) {
      // 老引擎的 addAll 回滚不彻底：自己把这次写了一半的缓存删掉，避免 activate 之后对上号
      try { await caches.delete(CACHE); } catch (e2) {}
      throw e;
    }
    // 不 skipWaiting：让旧页面先跑完，新版本在下次冷启动生效（避免刷题中途换代码）
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // 只清「本应用自己」的旧版本缓存：按 CACHE_PREFIX 前缀匹配，绝不碰同源其它应用的缓存
    const keys = await caches.keys();
    const mine = keys.filter(k => k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE);
    await Promise.all(mine.map(k => caches.delete(k).catch(() => false)));
    try { await self.clients.claim(); } catch (e) {}
  })());
});

function isShellRequest(req, url) {
  if (req.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;      // 跨域（AI/外链）永不接管
  if (NEVER.some(re => re.test(url.pathname))) return false;
  if (req.headers && req.headers.get('authorization')) return false;
  return true;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (!isShellRequest(req, url)) return;                     // 直接透传，不参与缓存

  // 页面导航：先走网络（保证能拿到新版本），失败再回退到缓存的 index.html
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const cache = await caches.open(CACHE);
          try { await cache.put('./index.html', res.clone()); } catch (e) {}
        }
        return res;
      } catch (e) {
        const cache = await caches.open(CACHE);
        const hit = await cache.match('./index.html', { ignoreSearch: true }) ||
                    await cache.match('./', { ignoreSearch: true });
        if (hit) return hit;
        return new Response('离线且没有缓存，请联网后重新打开 ChengGrind。', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  // 静态资源：缓存优先（?v= 用 ignoreSearch 匹配），缺失时联网并回填
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') {
        try { await cache.put(req, res.clone()); } catch (e) {}
      }
      return res;
    } catch (e) {
      return new Response('', { status: 504, statusText: 'offline' });
    }
  })());
});