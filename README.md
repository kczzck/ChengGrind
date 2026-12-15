# ChengGrind

**纯本地、离线、无广告的 Android 刷题 App**。单选 / 多选 / 判断 / 简答，答题卡、错题本、收藏夹、模拟考试、逐题正确率，题库自己导入。

**v2.7.1 · 超级重大更新：学习增强与进度同步。** 首次正确率和重练正确率独立统计，新增错题复活、知识掌握度、桌面小组件及跨设备进度同步。 [查看更新日志](CHANGELOG.md)

[![Release](https://img.shields.io/github/v/release/kczzck/ChengGrind?label=release&color=4f7cff)](https://github.com/kczzck/ChengGrind/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/kczzck/ChengGrind/total?color=4f7cff)](https://github.com/kczzck/ChengGrind/releases)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Android](https://img.shields.io/badge/Android-8.0%2B-3ddc84)]()

### [🌐 网页体验版](https://idyllic-sorbet-f75b83.netlify.app/)

网页版目前为 v2.6.3，供 iOS 非越狱用户使用。安卓用户尽量直接 [下载我打包好的 APK](https://github.com/kczzck/ChengGrind/releases/latest)。

> 网页版和 Android 安装包均不附带题库。首次使用请在「导入」页添加自己的题库。

<p align="center">
  <img src="docs/screenshots/01-home.png" width="31%" alt="首页：今日目标、待复习、错题本，一屏看清今天该做什么" />
  <img src="docs/screenshots/02-quiz.png" width="31%" alt="答题：点选即判，答完给答案和解析" />
  <img src="docs/screenshots/03-ask.png" width="31%" alt="问 AI：随时提问，题目自动带上" />
</p>
<p align="center">
  <img src="docs/screenshots/04-me.png" width="31%" alt="我的：AI 接口填完即用，设置折叠收进一屏" />
  <img src="docs/screenshots/05-stats.png" width="31%" alt="学习记录：累计作答、正确率、连续天数、最近 7 天" />
  <img src="docs/screenshots/06-map.png" width="31%" alt="完成度地图：记忆温度，越冷越该复习" />
</p>
<p align="center">
  <img src="docs/screenshots/07-settings.png" width="31%" alt="答题习惯：信心下注、犹豫曲线、否定词高亮" />
  <img src="docs/screenshots/08-import.png" width="31%" alt="导入：粘 JSON 或纯文本，自动识别后确认" />
  <img src="docs/screenshots/09-data.png" width="31%" alt="学习数据：平均用时、错因分布、犹豫曲线" />
</p>

界面深色卡片风格，答题逻辑参考主流题库 App：**单选/判断点选即判、多选提交判定、可随时「本题重练」/「整库重练」**。

- 包名：`com.minis.chenggrind`（想换自己的，改 `gen_manifest.py` 的 `PKG` 与 `ACT`、以及 `MainActivity.java` 的 package 后重新构建）
- 最低系统：Android 8.0（minSdk 26），targetSdk 34
- 应用名：ChengGrind
- 技术栈：一个 Activity + WebView，界面用 HTML/CSS/JS 写在 `assets/` 里，数据存本地文件（`files/store_*.json`）
- 使用震动和网络权限。Android 8–9 另声明外部存储写入权限，用于导出文件。

## 导入题库

题库不会转成 JSON？用 **[AI 题库转换提示词](AI题库转换提示词.md)**：

1. 打开文件页，点右上角 **Copy raw file** 一键复制
2. 粘给 ChatGPT / DeepSeek / 豆包，末尾接上你的题目原文（一次别超过 100 题）
3. 把返回的 JSON 粘到 App「导入」页，先看识别预览再确认

也支持直接粘纯文本（`1.题干 A.xx B.xx 答案：B`）自动识别。详见 **[题库导入说明](题库导入说明.md)**。

## AI 功能（可选）

不用也完全能刷题。想用的话：「我的 → AI 接口」填三样东西即可——接口地址、API Key、模型名，任何 OpenAI 兼容的服务都行（官方 API、中转站、本地 Ollama / LM Studio 都可以）。

| 功能 | 在哪 | 说明 |
| --- | --- | --- |
| 问 AI | 底栏第 4 个 tab | 多会话聊天，只带最近 12 条上下文；「解释当前题 / 我为什么做错 / 相关知识点」会把题目自动带上 |
| AI 补解析 | 我的 → 补全解析（AI） | 每批 20 题自动跑，进度实时显示，写完存进题库 |
| 举一反三 | 答题页解析下方 | 让 AI 出 3 道同考点不同问法的题，追加到题库末尾（实验功能） |

- Key 存在本机，不进安装包、不上传；仓库里没有任何密钥
- 不填 Key 时这些入口会提示你去配置，不会静默失败
- 批量补解析有保护：最多 80 批，连续两次返回格式不对就停

## 功能

- 首页：今日练题 / 待复习 / 错题本 / 收藏夹 / 学习记录
- 练习：顺序 / 随机、顺序起点（继续 / 从头 / 自选）、题型筛选、题量
- 答题：单选判断点选即判；多选提交判定；简答输入后自评；答后显示正确答案 + 解析
- 本题重练：当场清掉这一题的作答，选项/结果复原，进度回退到该题
- 整库重练：清空本库全部作答记录与进度（题库保留）
- 答题卡：格子跳题、整库重练入口
- 收藏夹：独立的一套作答状态，与主库互不影响，可做「收藏专项练习」
- 模拟考试：抽题数量 20/50/100/全部、乱序或按题号；考试中不判分，交卷出成绩单
- 搜索：按题干搜索全库 / 错题 / 收藏，点结果直接跳题
- 每题历史正确率（不受重练影响）+ 易错标记（错过 ≥2 次）
- 外观：题目字号 4 档、选项字号 3 档、紧凑选项
- 题库管理：重命名题库（题库列表「改名」或 我的 → 重命名当前题库）
- 题目编辑：答题页「编辑」可改题型、题干、选项（增删）、答案、解析，只影响这一道题
- 导入：JSON（Shiroha 格式）、纯文本自动识别、AI 提示词一键复制
- 手动答题习惯：答对自动下一题、左右滑动切题、答题震动
- 错题连对移出：连对 2/3/5 次自动退出错题本（可关），历史正确率保留
- 否定词高亮：题干里的「不 / 非 / 未 / 不得」自动加底色，防看漏题
- 折叠式设置页、关于页（版本 + GitHub 入口）

## 目录结构

```
app/src/main/java/com/minis/chenggrind/MainActivity.java  WebView 宿主 + 原生文件存储桥 + 图标自检
app/src/main/assets/index.html                          界面结构（五个标签页 + 各面板）
app/src/main/assets/styles.css                          深色主题样式
app/src/main/assets/app.js                              核心业务逻辑（题库/作答/统计/导入）
app/src/main/assets/plan.js                             备考计划、顽固错题与专项练习
app/src/main/assets/insights.js                         学习日历与报告
app/src/main/assets/memo.js                             笔记和 AI 口诀
app/src/main/assets/reading.js                          字号及专注模式
app/src/main/assets/study.css                           学习工具和护眼主题样式
app/src/main/assets/banks.js                            内置题库（本仓库为空，自行放题）
app/src/main/res/drawable/ic_launcher.png               应用图标
tools/gen_manifest.py                                   生成二进制 AndroidManifest.xml
tools/gen_res.py                                        生成最小 resources.arsc（只含图标）
tools/pack.py                                           打包 APK（含 4 字节对齐）
tools/axml.py                                           手写 AXML / StringPool（无 aapt 依赖）
tools/Sign.java                                         apksig 签名小工具（v1+v2+v3）
build.sh                                                一键构建（JDK + python3）
```

## 构建

构建需要 JDK 11+、Python 3、Android 平台包和 Android Build Tools 的 `aapt2`（加入 PATH，或通过 `AAPT2` 指定路径）。不需要 Gradle：

```bash
# 1) 准备两个 jar 放进 tools/（不随仓库分发）
#    android.jar  Android SDK 平台包（android-34 或更新）
#    r8.jar       https://maven.google.com/com/android/tools/r8/8.3.37/r8-8.3.37.jar

# 2) 构建（未签名包 -> build/app_unsigned.apk）
sh build.sh

# 3) 要签名就再加 apksig.jar 和自己的 keystore
#    apksig.jar   com.android.tools.build:apksig:8.3.1
keytool -genkeypair -keystore keys/ks.p12 -storetype PKCS12 -alias app \
        -keyalg RSA -keysize 2048 -validity 10000 \
        -storepass 你的密码 -dname "CN=Your Name"
KS_PASS=你的密码 KS_ALIAS=app sh build.sh     # -> dist/ChengGrind_vX.Y.Z.apk
```

构建流水线：`javac` → `r8/D8` → `gen_manifest.py`（手写 AXML）→ `gen_res.py`（用 aapt2 编译桌面小组件资源）→ `pack.py`（4 字节对齐打包）→ `Sign.java`（apksig v1+v2+v3）。

想用 Android Studio 也行：把 `app/src/main/*` 按标准 Gradle 工程摆好，`assets/`、`res/`、`AndroidManifest.xml`（按 `gen_manifest.py` 里的内容改写成普通 XML）都能直接搬。

## 题库格式

导入页支持两种输入：

1. **JSON**（常见刷题 App 通用的题目结构）

```json
[
  {"type":"SINGLE","number":"1","question":"题干",
   "options":[{"key":"A","text":"选项A"},{"key":"B","text":"选项B"}],
   "answer":["A"],"analysis":"解析"},
  {"type":"MULTIPLE","question":"题干","options":["甲","乙","丙","丁"],"answer":["B","C"]},
  {"type":"JUDGE","question":"判断题题干","answer":["正确"]},
  {"type":"SHORT","question":"简答题题干","answer":["参考答案"]}
]
```

字段：`type`（SINGLE/MULTIPLE/JUDGE/SHORT）、`question`、`options`、`answer`、`analysis`、`number`、`id`（可省）。
判断题可省略 `options`，App 会自动补「正确/错误」；`options` 也可以是纯字符串数组，自动编号 A/B/C。

2. **纯文本**（App 内自动识别）

```
1. 题干
A. 选项一
B. 选项二
答案：B
解析：……
```

题号 `1.` `2、` `3)` 均可；选项 `A.` `B、` 开头、一行一个；答案行 `答案：B` / `正确答案：B、C` / `答案：正确`。

## 数据与隐私

- 题库：`<app>/files/store_chenggrind_banks_v1.json`
- 作答/统计/设置：`<app>/files/store_chenggrind_state_v1.json`
- 离线练习无需联网。使用 AI 时，应用会将相应题目、会话内容或导入文件中提取的文本发给你配置的服务。完整备份含接口设置与聊天记录，请勿公开分享。

## 许可

MIT，见 LICENSE。题干内容由使用者自行提供，仓库不附带任何第三方题库。
## 发布记录

### [v2.6.3 · 重大更新：过渡动画重点优化](https://github.com/kczzck/ChengGrind/releases/tag/v2.6.3)

相较 v2.5.0，重点改善底栏和答题页切换、随机续刷与答题卡操作。详见 [更新日志](CHANGELOG.md)。

### [v2.5.0 · 备考计划与学习报告](CHANGELOG.md)

新增学习计划、顽固错题本、日历、报告、笔记、AI 口诀、字号滑块、护眼主题和专注模式。修复复习时提前显示答案、错题移出后完成度下降等问题。

### v2.2.9

支持生成并预览单题 AI 解析，可在编辑页删除题目。

### v2.2.8（重大更新：内置 AI）

这是 ChengGrind 第一次有自己的 AI。它不再只是一个刷题器 —— 答错的题可以当场问「为什么」，题库缺解析能一口气补齐，还能让 AI 照着考点出变式题。

**内置 AI 接口**
- 「我的 → AI 接口」：接口地址 + API Key + 模型名，任何 OpenAI 兼容服务都能接（官方、中转、本地 Ollama / LM Studio）
- Key 只存在本机，不进安装包、不上传；保存后「测试连接」会真发一句话验证通路
- 新增 INTERNET 权限，但**不填 Key 就完全不联网**，原有离线体验不变

**问 AI（新页面）**
- 底栏第 4 个 tab，随时开聊
- 多会话：「＋ 新对话」一键清空上下文，「记录」里能翻回以前的对话
- 每次请求只带最近 12 条，页面会告诉你「本对话 N 条，最多带 12 条」，不会越聊越贵
- 三个快捷提问：解释当前题 / 我为什么做错 / 相关知识点，自动把题干、选项、正确答案、解析一起带上

**AI 补解析**
- 我的 → 补全解析（AI）→「AI 自动补全」：每批 20 题循环跑，进度实时显示
- 写完立刻存进题库，下次打开就在，不用重跑
- 有保护：最多 80 批；连续两次解析不出题目自动停，不会无脑烧额度

**举一反三（实验功能）**
- 答题页解析下方，一键让 AI 出 3 道同考点、不同问法的题，自动追加到题库末尾
- 按钮下方已标注「实验功能，可能出现异常，还在更新」

**复习与刷题**
- 错题连对移出：在错题复习里连对 2 / 3 / 5 次（可关）自动退出错题本，作答历史与正确率全部保留
- 否定词高亮：题干里的「不 / 非 / 未 / 不得 / 不属于」自动加底色，防判断题看漏字
- 设置页全部改成折叠卡片，一屏看完；控件换成等宽网格
- 题库列表显示完整名称（不再出现「电力…」「张佳…」）
- 新增「关于」页：版本、存储统计、GitHub 入口

**修复**
- 键盘弹出时整页被顶飞、底栏位置错乱 → 改由原生上报输入法高度，只抬输入栏，底栏留在原位被键盘盖住
- 白色主题下题干、选项、首页数字几乎看不见（补齐整套颜色变量）
- 问答页会在首页上面浮一层（ID 选择器压过了 `.screen` 的 `display:none`）
- 删除题库 / 关闭按钮只有文字宽度，现在铺满一行
- 部分页面标题贴住状态栏 → 补上安全区高度实时上报
- 导入页新增提示：不要用「问 AI」页转题库，它只是轻量答疑助手

### v1.0.28（重大更新）

复习引擎、视觉、手感三层一起换了一遍。

**复习**
- **简化的遗忘曲线**：每题记「下次该复习的日子」，答对间隔 1 → 3 → 7 → 18 → 45 天递增，答错当天重排。首页「待复习」现在是真实到期数（以前其实是错题数），点一下直接开复习
- **信心下注**：答题前可选「确定 / 不确定」。不确定却答对 → 标为「侥幸」，明天重新出现；确定且答对 → 间隔拉得更长。可关
- **记忆温度地图**：1000 题画成热度格子，颜色按「离该复习还有多远」衰减 —— 橙（刚答过）→ 黄 → 青 → 蓝（该复习了），答错过的带红框。入口在首页题库名下方

**手感**
- 答题音效（Web Audio 现场合成，无音频文件）：答对「叮」、答错「噗」，可关
- 连对激励：连对 3/5/10… 时提示一句 + 进度条闪一下，可关
- 答题震动升级为 **4 档强度**（关 / 弱 / 中 / 强），选中即试震
- 每题计时 + 错因标签（不会 / 看错题 / 蒙的），汇总成「平均每题 X 秒」「错因分布」
- 犹豫曲线：学习数据里画出最近 30 题耗时，变慢往往早于正确率下跌

**维护**
- **AI 补解析闭环**：一键导出「缺解析的题目 + 提示词」，AI 返回 JSON 粘回来只合并解析字段，不动作答记录
- 深夜关怀：23:00–05:00 打开 App 会弹一句「这么晚了还在刷…」，选「睡了」直接退出

**修复**
- 「易错 · 错过 N 次」标签在长文案下溢出切边 → 改为「易错 ×N」并允许换行
- 深夜弹窗按钮点不动（HTML 写在 script 之后，事件没绑上）
- 复习到期日按本地日期计算（原用 UTC，凌晨 0–8 点会偏一天）

### v1.0.18

**新增**
- 练习页左上角「第 X / Y 题」改为**进度条**，数字居中写在条里，填充 = 当前/总数，六套主题各自配色
- 题库页新增**完成度**：`本轮已做`（蓝色，整库重练会清零）与 `累计做过`（绿色，重练不清零）两条 4px 细进度条
- **答题震动 4 档**：关 / 弱 / 中 / 强，选中立即试震一次；旧设置自动迁移（原「关」→ 关，原「开」→ 中）
- 「切换题库」列表每行显示该题库的完成百分比

**调整**
- 「答题习惯」整块从练习页移到 **我的**页（主题卡片下方），练习页更清爽
- 顺序起点去掉无效的「自选」按钮（点它不改变起点，属于摆设）
- 小标题与下方按钮的间距统一为 18px / 10px，不再贴在一起

**修复**
- **「题目字号」标签丢失、四个字号按钮挤成一排**：该段 HTML 被写成不存在的类 `muted smallow`，同时丢了 `chip-row` 布局类
- 题目颜色 / 选项颜色标签与色点之间过于贴近

### v1.0.11
- 练习页页头重排：`练习模式` 一行标题，「编辑 / 设置 / 正确率」移到标题下方的同一行
- 题目行只保留 收藏 / 答题卡 / 斩，「第 X / Y 题」不再被按钮挤压换行

### v1.0.10
- **题目可编辑**：答题页右上「✎ 编辑」打开编辑面板，可改题型（单选/多选/判断/简答）、题干、选项增删、答案、解析
- 保存时校验：题干必填、选择类至少 2 个选项、单选只能一个答案、答案必须是有效选项
- 只改这一道题；若题型/选项/答案变了，会清掉这题的作答记录避免对不上，历史正确率保留

### v1.0.9
- **题库名称可编辑**：题库列表每行新增「改名」按钮，「我的 → 重命名当前题库」也能改；改名不动题目和作答记录，按 Enter 直接保存、Esc 取消
- 题库列表里超长名称单行省略，不再把题数和按钮挤出去
- 版本号显示统一为 1.0.9

### v1.0.8
- 收藏夹与错题复习改为**独立作答作用域**（`__fav__` / `__wrong__`），重练不再清掉主题库记录
- 答题卡格子改用 flex + `calc((100% - 40px)/5)`，修掉老内核下被裁/挤在一起的问题
- 本题重练不再整页重启；切题动画去掉纵向重定位（防闪）
- 记录误清空后可恢复（`*_prev_v1` 备份）
- 题目/选项颜色、字号、紧凑选项、答题震动、答对自动下一题等外观与手感打磨

### v1.0.0
首个发布版。功能：练习（顺序/随机/起点/题型/题量）、答题（单选判断点选即判、多选提交、简答自评）、
本题重练 / 整库重练（当场生效）、答题卡、收藏夹（独立作答状态）、模拟考试、搜题、
每题历史正确率与易错标记、六套主题、题目/选项颜色与字号、紧凑选项、
答对自动下一题、左右滑动切题（26px 快速轻扫即可）、答题震动、
导入（JSON / 纯文本自动识别 / AI 提示词）、题库管理、记录误清空可恢复。

## 致谢

界面布局参考了开源项目 **Shiroha Quiz**（作者 [reiqr](https://github.com/reiqr)，仓库：[reiqr/shiroha-quiz](https://github.com/reiqr/shiroha-quiz)，GPL-3.0）。

本项目未使用、未修改其任何源代码与美术素材，仅参考其信息层级与页面结构，属于独立实现，因此本项目采用 MIT 许可。

> 提示：Shiroha Quiz 采用 GPL-3.0。若你在本项目中直接复制它的代码片段，按 GPL 要求，你的项目也需要改为 GPL-3.0 并公开源码；仅参考设计不触发该义务。


