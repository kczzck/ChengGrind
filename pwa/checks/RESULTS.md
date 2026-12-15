# ChengGrind PWA · 自检与实测记录

环境：Alpine Linux（PRoot，aarch64）+ node(v22) + Python3 + Pillow。
浏览器实测在设备内置 WebKit/Chromium 内核里跑（`http://127.0.0.1:8791/…`，安全上下文，SW 可注册）。
**没有 iPhone 真机 / 模拟器**，所以 iOS 专属行为（主屏幕图标、状态栏、分享面板）按平台文档实现，
真机验收项见 README 第 1、11 节。

## 1. 静态自检：157 / 157 通过

```sh
cd /var/minis/shared/chenggrind/pwa && python3 checks/static_check.py
# ChengGrind PWA 静态自检  通过 157 / 157 ✅
```

覆盖范围：

| 组 | 检查点 |
|----|--------|
| 文件 | 18 个运行时文件全部存在（HTML/CSS/5 个 JS/manifest/sw/图标） |
| 语法 | `node --check` 全部 JS（含 `sw.js`、`pwa-bridge.js`） |
| 题库 | `banks.js` 是空壳；`index.html`/`app.js`/`pwa.css`/`pwa-bridge.js` 不定义 `__SEED_BANKS` |
| manifest | 可解析、`display: standalone`、`start_url: ./index.html`、`scope: ./`、`lang: zh`、5 个图标尺寸与磁盘实际像素一致、含 maskable、全相对路径 |
| index.html | manifest / apple-touch-icon(180) / apple-mobile-web-app-capable+title / theme-color / pwa.css、先 pwa-bridge 再 app.js、不再引 ios-bridge 与 ios.css、无绝对 http(s) 资源、`viewport-fit=cover` |
| CSP | `manifest-src 'self'`、`worker-src 'self'`、`connect-src` 含 https:、`script-src 'self' file: minis:`、`object-src 'none'` |
| SW | 版本号 CACHE、预缓存清单文件都存在、只处理 GET、跨域透传、排除 Authorization 与 `/chat/completions`、不 skipWaiting、**按自有前缀清理**（不按 `k !== CACHE` 全删）、**addAll 原子安装 + 失败删半套 + rethrow** |
| bridge | 有 `CGPWAStore`/`__CG_STORE_READY`/`flush()`/`CGPWAExport`、用 IndexedDB、同步镜像、localStorage 迁移、quota 分支、share+download、不定义 `CG_IOS_REQ`/`NativeStore`/`NativeUI`、非安全上下文跳过 SW、安全区与键盘、全文无 `console.log` |
| app.js | Store 优先走 CGPWAStore、`flushAsync()`、boot await 预载、导出先走 CGPWAExport、**两处 reload 前都有 flushAsync**、AI `mode:'cors'`+`credentials:'omit'` 且无代理、导出抹 Key + `aiKeyRedacted`、openExternal 用 `<a target=_blank>`、APP_VER 仍 2.5.7 |
| 安全 | 全目录无 `sk-…`/`Bearer …`/`ghp_…` 明文；无硬编码后端主机（只有 github.com 与 api.openai.com 作为链接/占位符） |
| 隔离 | 不含 Swift/ios 桥接文件；不改 Android/iOS 目录 |

## 2. 浏览器冒烟（真实跑通）

| 场景 | 做法 | 结果 |
|------|------|------|
| 首屏 | 打开 `index.html` | 首页正常渲染（截图核对：日期/问候/今日目标/今日学习状态/倒计时/错题本/收藏夹/tabbar 全部显示，暗色主题正常） |
| bridge 状态 | `CGPWA.info()` | `{mode:'idb', db:true, loaded:true, sw:'registered', keys:[state,banks]}` |
| 导入题库 | `importText(JSON)` | 题库入库、`saveBanks()` 写入 |
| 答题 | 点选正确选项 | 判定成功、自动跳下一题（进度 2/6）、作答记录写入 |
| 持久化 | 刷新页面 | 题库名、题数、作答记录、`today.count` 全部保留（IndexedDB 生效） |
| 恢复备份 | `restoreFromText(2 题库备份)` → 点「确定」 | 页面 reload 后：2 个题库、题目数 3+2、两套作答、收藏、today=7、activeBankId 全部正确 → **flush-before-reload 有效** |
| 清空数据 | 「我的 → 清空全部数据」→ 确定 | reload 后只剩「空题库」、作答清空、IDB 只剩 2 个键 → **删除也等到了事务提交** |
| 导出 | `saveTextFileAsync` 三种桩 + 真实调用 | `{ok:true,where:'分享面板'}` / `{ok:false,cancelled:true}` / `{ok:false,msg:'boom'}`；真实通道（无 `navigator.share` 的桌面内核）→ `{ok:true, where:'Safari 下载项 / 文件 App'}`，文件确实下载 |
| 备份不含 Key | `JSON.stringify(backupObject())` | 不含 `sk-…`；`settings.ai = {base, key:'', model, aiKeyRedacted:true}` |
| AI 直连 | 填 `http://127.0.0.1:8799/v1` 后 `aiChat()` | 报「连不上 AI 接口：请确认地址可直接访问（HTTPS）且服务端允许浏览器跨域（CORS）访问」；错误文案里**没有** URL、**没有** Key（`sk-test`/`127.0.0.1` 均未出现） |
| 离线 | 杀掉本地服务器后刷新 | 页面仍能打开并加载全部外壳（SW 缓存命中）；未缓存路径返回 SW 的 504 → 确认不是误判「服务器还在」 |
| localStorage 迁移 | 新源先用 `seed.html` 写旧版 key 再进 app | IDB 拿到 `state`+`banks`，localStorage 被清空（`lsKeysLeft: []`），题库/作答/收藏/today 全部还原 |
| 大题库容量 | 2000 题（约 633KB）写入 | 27ms 完成，无配额错误；3MB 级单键写入也正常（IDB 不受 localStorage ~5MB 限制） |

## 3. Service Worker 专项（按修正要求复测）

| 场景 | 做法 | 结果 |
|------|------|------|
| 首次安装 | 打开页面 → `getRegistrations()` | 18 项外壳全部入 `chenggrind-shell-v2.5.7-*`，`scope = http://127.0.0.1:8791/`，页面 controlled |
| **不误删同源其它缓存** | 先建 `other-app-cache`（含 `/foreign.txt='keep me'`），升级 SW 后冷启动 | 缓存只剩 `['chenggrind-shell-v2.5.7-2','other-app-cache']`；`other-app-cache` 内容仍是 `keep me` → 旧版自家的 `…-v2.5.7-1` 被删，别人的没动 |
| **安装失败不留半套** | 复制一份 app，删掉 `icons/icon-32.png`（404），新端口首次访问 | `caches.keys() === []`、`getRegistrations().length === 0`、页面未受控但**功能照常**（首页正常、题库为空壳）→ addAll 原子失败 + 回滚删除生效 |
| 不 skipWaiting | 更新 sw.js 后 | 新 worker 进 `waiting`，旧页面继续跑；页面提示「新版本已下载，下次打开生效」；全部客户端关闭后（开新标签页）新版本 activated |
| AI 不进缓存 | `isShellRequest()` 逻辑 + 静态检查 | 非 GET / 跨域 / `Authorization` / `/chat/completions` 一律 return（不接管），因此 AI 的 POST 请求根本不会进缓存层 |
| 非安全上下文 | `file://`、`minis://` 预览 | 注册被跳过（`CGPWA.info().sw === 'insecure'`），页面功能不受影响 |

## 4. 仍未验证（需真机）

1. iPhone Safari「分享 → 添加到主屏幕」后的图标、名称、状态栏（`black-translucent`）、无地址栏；
2. 主屏幕窗口里 `navigator.share({files})` 弹出系统分享面板并「存储到文件」成功；
3. 主屏幕窗口里 `<a download>` 是否被拦（因此导出把分享面板放在第一位）；
4. 刘海 / Home 指示条安全区（`pwa.css` 用 `env(safe-area-inset-*)`，`applyInsets()` 探针实测在本内核返回 0）；
5. 「问 AI」键盘弹出时输入栏是否跟随（`visualViewport` → `window.__KB` → app.js `syncKbd()`）；
6. 真机大题库（>3MB）首次写入耗时与系统配额提示。