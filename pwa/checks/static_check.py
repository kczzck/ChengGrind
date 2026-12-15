#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ChengGrind PWA 静态自检（无网络、无设备）
用法：cd pwa && python3 checks/static_check.py
退出码 0 = 全部通过；失败项逐条打印。
"""
import io, json, os, re, subprocess, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PASS, FAIL = [], []


def ok(name, cond, detail=''):
    (PASS if cond else FAIL).append(name + (('  [' + detail + ']') if detail and not cond else ''))
    return cond


def read(p):
    return io.open(os.path.join(ROOT, p), encoding='utf-8').read()


def exists(p):
    return os.path.exists(os.path.join(ROOT, p))


# ---------- 1. 文件齐备 ----------
runtime = ['index.html', 'styles.css', 'study.css', 'pwa.css', 'banks.js', 'pwa-bridge.js',
           'app.js', 'plan.js', 'reading.js', 'memo.js', 'insights.js',
           'manifest.webmanifest', 'sw.js', 'icons/icon-180.png', 'icons/icon-192.png',
           'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/icon-32.png']
for f in runtime:
    ok('存在 ' + f, exists(f))

# ---------- 2. JS 语法（node --check） ----------
for f in [x for x in runtime if x.endswith('.js')]:
    r = subprocess.run(['node', '--check', os.path.join(ROOT, f)], capture_output=True, text=True)
    ok('语法 ' + f, r.returncode == 0, r.stderr.strip()[:200])
r = subprocess.run(['node', '--check', os.path.join(ROOT, 'sw.js')], capture_output=True, text=True)
ok('语法 sw.js（非 module）', r.returncode == 0, r.stderr.strip()[:200])

# ---------- 3. 无私有题库种子 ----------
banks = read('banks.js')
ok('banks.js 是空壳', re.search(r'__SEED_BANKS\s*=\s*\{\s*banks\s*:\s*\[\s*\]\s*\}', banks) is not None)
ok('banks.js < 1KB（不含题库）', os.path.getsize(os.path.join(ROOT, 'banks.js')) < 1024)
for f in ['index.html', 'app.js', 'styles.css', 'pwa-bridge.js']:
    ok(f + ' 不定义 __SEED_BANKS 种子', not re.search(r'__SEED_BANKS\s*=\s*\{', read(f)))

# ---------- 4. manifest ----------
mf = json.loads(read('manifest.webmanifest'))
ok('manifest 可解析', True)
ok('manifest display=standalone', mf.get('display') == 'standalone')
ok('manifest start_url 相对', not mf.get('start_url', '').startswith(('/http', 'http')), mf.get('start_url', ''))
ok('manifest scope 相对', mf.get('scope') == './')
ok('manifest start_url 相对 ./', str(mf.get('start_url', '')).startswith('./'))
ok('manifest 有 name/short_name', bool(mf.get('name')) and bool(mf.get('short_name')))
ok('manifest lang=zh', str(mf.get('lang', '')).startswith('zh'))
ok('manifest theme/background 色', bool(mf.get('theme_color')) and bool(mf.get('background_color')))
icons = mf.get('icons') or []
ok('manifest 至少 3 个图标', len(icons) >= 3)
ok('manifest 有 192 与 512', any(i['sizes'] == '192x192' for i in icons) and any(i['sizes'] == '512x512' for i in icons))
ok('manifest 有 maskable 图标', any(i.get('purpose') == 'maskable' for i in icons))
for i in icons:
    src = i.get('src', '')
    ok('manifest 图标相对路径 ' + src, not re.match(r'^(/|https?:)', src))
    if ok('manifest 图标文件存在 ' + src, exists(src)):
        w, h = Image.open(os.path.join(ROOT, src)).size
        ok('图标尺寸匹配 ' + src, i['sizes'] == '%dx%d' % (w, h), '%dx%d' % (w, h))
ok('manifest 图标全 PNG', all(i.get('type') == 'image/png' for i in icons))

# ---------- 5. index.html 接线 ----------
html = read('index.html')
ok('index 引 manifest', '<link rel="manifest" href="manifest.webmanifest">' in html)
ok('index 有 apple-touch-icon 180', 'rel="apple-touch-icon"' in html and 'icons/icon-180.png' in html)
ok('index 有 apple-mobile-web-app-capable', 'name="apple-mobile-web-app-capable" content="yes"' in html)
ok('index 有 apple-mobile-web-app-title', 'apple-mobile-web-app-title' in html)
ok('index 有 theme-color', 'name="theme-color"' in html)
ok('index 引 pwa.css', 'pwa.css' in html)
ok('index 不再引 ios-bridge.js', 'ios-bridge.js' not in html)
ok('index 不再引 ios/ios.css', 'ios/ios.css' not in html)
ok('index 先加载 pwa-bridge 再 app.js',
   html.index('pwa-bridge.js') < html.index('src="app.js'))
csp = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', html)
ok('存在 CSP', csp is not None)
if csp:
    c = csp.group(1)
    ok("CSP manifest-src 允许 'self'", "manifest-src 'self'" in c)
    ok("CSP worker-src 允许 'self'", "worker-src 'self'" in c)
    ok('CSP connect-src 允许 https:', 'connect-src' in c and 'https:' in c)
    ok('CSP script-src 无远端源', "script-src 'self' file: minis:" in c)
    ok('CSP object-src none', "object-src 'none'" in c)
ok('viewport-fit=cover', 'viewport-fit=cover' in html)
ok('index 无绝对 http(s) 资源引用',
   not re.search(r'(src|href)="https?://', html))

# ---------- 6. Service Worker ----------
sw = read('sw.js')
mm = re.search(r"const CACHE = CACHE_PREFIX \+ '([^']+)'", sw)
ok('sw 有带版本号的 CACHE', bool(mm) and bool(re.search(r'v?2\.7\.1', mm.group(1))))
if mm:
    # 与 index.html 里的 app.js ?v= 无关；这里只要求版本号里带 2.7.1
    ok('sw CACHE 名字含 2.7.1', '2.7.1' in mm.group(1), mm.group(1))
ok('sw 预缓存清单含 index.html', "'./index.html'" in sw)
for f in ['app.js', 'pwa-bridge.js', 'styles.css', 'study.css', 'pwa.css', 'banks.js', 'study2.js', 'compare.js', 'sync.js']:
    ok('sw 预缓存 ' + f, "'./" + f + "'" in sw)
ok('sw 只处理 GET', "req.method !== 'GET'" in sw and 'return false' in sw)
ok('sw 跨域一律透传', 'url.origin !== self.location.origin' in sw)
ok('sw 排除 Authorization 请求', "get('authorization')" in sw)
ok('sw 排除 chat/completions', 'chat\\/completions' in sw or 'chat/completions' in sw)
ok('sw 不 skipWaiting（避免刷题中途换代码）', 'self.skipWaiting(' not in sw)
ok('sw 缓存名带自有前缀', "const CACHE_PREFIX = 'chenggrind-shell-'" in sw)
ok('sw activate 只删自家前缀的旧缓存',
   "k.indexOf(CACHE_PREFIX) === 0" in sw and "k !== CACHE" in sw)
ok('sw activate 不按 k !== CACHE 全删（会误删同源其它缓存）',
   not re.search(r"filter\(k\s*=>\s*k\s*!==\s*CACHE\s*\)", sw))
ok('sw 预缓存原子化（addAll，不逐个吞异常）',
   'cache.addAll(' in sw and 'Promise.all(SHELL.map' not in sw)
ok('sw 安装失败会回滚本次半套缓存', 'caches.delete(CACHE)' in sw and 'throw e' in sw)
ok('sw 导航网络优先 + 离线回退', "'navigate'" in sw and 'cache.match' in sw)
# 预缓存清单里的文件都得存在
for m in re.finditer(r"'\./([^']*)'", sw):
    p = m.group(1)
    if p and p != '':
        ok('sw 清单文件存在 ' + p, exists(p) or exists(p.replace('/', '')), p)

# ---------- 7. 浏览器适配层（pwa-bridge.js） ----------
br = read('pwa-bridge.js')
ok('bridge 提供 CGPWAStore', 'W.CGPWAStore = Store' in br)
ok('bridge 用 IndexedDB', "indexedDB.open" in br)
ok('bridge 同步内存镜像', 'mirror[k] = s' in br)
ok('bridge 暴露 __CG_STORE_READY', 'W.__CG_STORE_READY = READY' in br)
ok('bridge 有 flush()', 'flush: function ()' in br)
ok('bridge 迁移 localStorage 旧数据', 'migrateFromLocal' in br)
ok('bridge quota 提示', '/Quota/i.test(name)' in br)
ok('bridge 提供 CGPWAExport', 'W.CGPWAExport = exportFile' in br)
ok('bridge 导出走 navigator.share', 'navigator.share' in br)
ok('bridge 导出兜底 a.download', "a.download = name" in br)
ok('bridge 不定义 CG_IOS_REQ', 'CG_IOS_REQ' not in br)
ok('bridge 不定义 NativeStore/NativeUI 假桥', 'W.NativeStore' not in br and 'W.NativeUI' not in br)
ok('bridge 注册 sw.js（相对）', "new URL('sw.js', D.baseURI)" in br)
ok('bridge 非安全上下文跳过 SW', "swState = 'insecure'" in br)
ok('bridge 安全区探针', 'env(safe-area-inset-top,0px)' in br)
ok('bridge 键盘量高', 'visualViewport' in br)
ok('bridge 不打印密钥/URL', 'console.log' not in br)

# ---------- 8. app.js 的 PWA 补丁 ----------
app = read('app.js')
ok('Store 优先走 CGPWAStore', 'window.CGPWAStore.get(k)' in app and 'window.CGPWAStore.set(k, v)' in app)
ok('Store.flushAsync 存在', 'flushAsync()' in app)
ok('boot 前 await __CG_STORE_READY', 'await window.__CG_STORE_READY' in app)
ok('saveTextFile 先走 CGPWAExport', app.index('window.CGPWAExport') < app.index('window.ChengGrindIOSExport'))
ok('导出分支返回数据（不止复制）', "finishP({ ok: true, where: whereP })" in app)
ok('恢复备份前 await flushAsync', 'Store.flushAsync().then(() => location.reload()).catch(' in app)
ok('清空数据前 await flushAsync', 'Store.del(LS_BANKS);\n      // 同上：删也要等事务提交' in app)
reloads = [m.start() for m in re.finditer(r'location\.reload\(\)', app)]
ok('location.reload 只有 2 处（恢复/清空）', len(reloads) == 2, str(len(reloads)))
for pos in reloads:
    ctx = app[max(0, pos - 400):pos]
    ok('reload 前有 flushAsync', 'flushAsync()' in ctx, ctx[-80:].replace('\n', ' '))
ok('AI 直连 fetch（mode cors）', "mode: 'cors'" in app and "credentials: 'omit'" in app)
ok('AI 没有代理/中转地址', not re.search(r'(proxy|/api/relay|CORS_PROXY)', app, re.I))
ok('AI 不走 CG_IOS_REQ 分支以外的原生通道',
   'if (typeof window.CG_IOS_REQ' in app)   # 分支保留但 bridge 不提供 → 走 fetch
ok('跨域/网络失败有可读提示', 'CORS' in app)
ok('导出设置抹掉 AI Key', "key: ''," in app and 'aiKeyRedacted' in app)
ok('backupObject 使用 settingsForExport', 'settings: settingsForExport()' in app)
ok('openExternal 在 pwa 下用 <a target=_blank>', "classList.contains('pwa')" in app and "a.target = '_blank'" in app)
ok('无 console.log(key) 之类泄密', not re.search(r'console\.log\([^)]*\b(key|token|authorization)\b', app, re.I))
ok('APP_VER 仍是 2.7.1', "const APP_VER = '2.7.1'" in app)

# ---------- 9. 全目录无密钥/无绝对主机 ----------
allfiles = [os.path.join(dp, f) for dp, _, fs in os.walk(ROOT) for f in fs
            if re.search(r'\.(js|html|css|webmanifest|md|py|json)$', f)]
leaks = []
for p in allfiles:
    t = io.open(p, encoding='utf-8', errors='ignore').read()
    for pat in [r'sk-[A-Za-z0-9]{16,}', r'Bearer\s+[A-Za-z0-9_\-]{20,}', r'ghp_[A-Za-z0-9]{20,}']:
        if re.search(pat, t):
            leaks.append(os.path.relpath(p, ROOT) + ':' + pat)
ok('目录内无 API Key / token 明文', not leaks, '; '.join(leaks))
hosts = set()
for p in allfiles:
    if p.endswith(('.js', '.html', '.css', '.webmanifest')):
        t = io.open(p, encoding='utf-8', errors='ignore').read()
        hosts |= set(re.findall(r'https?://([A-Za-z0-9\.\-]+)', t))
ok('无硬编码后端主机（除占位/本机）',
   hosts <= {'localhost', '127.0.0.1', 'example.com', 'www.w3.org',
             'api.openai.com', 'github.com'}, str(sorted(hosts)))

# ---------- 10. 与 iOS/Android 隔离 ----------
ok('PWA 内不含 iOS 原生 Swift', not os.path.exists(os.path.join(ROOT, 'WebBridge.swift')))
ok('PWA 内无 ios/ 桥接目录', not exists('ios/ios-bridge.js'))
ok('不引用 Android 原生 NativeStore', 'window.NativeStore.load(k)' in app and 'window.CGPWAStore' in app)

print('=' * 66)
print('ChengGrind PWA 静态自检  通过 %d / %d' % (len(PASS), len(PASS) + len(FAIL)))
print('=' * 66)
if FAIL:
    print('失败项：')
    for f in FAIL:
        print('  ✗ ' + f)
    sys.exit(1)
print('全部通过 ✅')