# ChengGrind

ChengGrind 是一个纯本地、无联网、无广告的刷题 App（**v1.0.0 发布版**）。界面深色卡片风格，答题逻辑参考主流题库 App：
**单选/判断点选即判、多选提交判定、可随时「本题重练」/「整库重练」**。

- 包名：`com.minis.chenggrind`（想换自己的，改 `gen_manifest.py` 的 `PKG` 与 `ACT`、以及 `MainActivity.java` 的 package 后重新构建）
- 最低系统：Android 8.0（minSdk 26），targetSdk 34
- 应用名：ChengGrind
- 技术栈：一个 Activity + WebView，界面用 HTML/CSS/JS 写在 `assets/` 里，数据存本地文件（`files/store_*.json`）
- 不申请网络权限（只有 VIBRATE 用于答题震动），所有数据只在本机

## 导入题库

题库不会转成 JSON？用 **[AI 题库转换提示词](AI题库转换提示词.md)**：

1. 打开文件页，点右上角 **Copy raw file** 一键复制
2. 粘给 ChatGPT / DeepSeek / 豆包，末尾接上你的题目原文（一次别超过 100 题）
3. 把返回的 JSON 粘到 App「导入」页，先看识别预览再确认

也支持直接粘纯文本（`1.题干 A.xx B.xx 答案：B`）自动识别。详见 **[题库导入说明](题库导入说明.md)**。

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
- 导入：JSON（Shiroha 格式）、纯文本自动识别、AI 提示词一键复制
- 手动答题习惯：答对自动下一题、左右滑动切题、答题震动

## 目录结构

```
app/src/main/java/com/minis/shiroha/MainActivity.java   WebView 宿主 + 原生文件存储桥 + 图标自检
app/src/main/assets/index.html                          界面结构（四个标签页 + 各面板）
app/src/main/assets/styles.css                          深色主题样式
app/src/main/assets/app.js                              全部业务逻辑（题库/作答/统计/导入）
app/src/main/assets/banks.js                            内置题库（本仓库为空，自行放题）
app/src/main/res/drawable/ic_launcher.png               应用图标
tools/gen_manifest.py                                   生成二进制 AndroidManifest.xml
tools/gen_res.py                                        生成最小 resources.arsc（只含图标）
tools/pack.py                                           打包 APK（含 4 字节对齐）
```

## 构建

本项目**不依赖 Android SDK / Gradle**，用 JDK 就能出包（这也是它最初的样子）：

```bash
# 需要的三个 jar（从 maven 自行下载）：
#   android.jar   Android SDK 平台包（android-30 即可）
#   r8.jar        com.android.tools:r8:8.3.37
#   apksig.jar    com.android.tools.build:apksig:8.3.1
TOOLS=/path/to/tools

# 1) 编译 + dex
javac --release 8 -cp $TOOLS/android.jar -d build/cls app/src/main/java/com/minis/shiroha/MainActivity.java
mkdir -p build/dex
java -cp $TOOLS/r8.jar com.android.tools.r8.D8 --min-api 26 --lib $TOOLS/android.jar \
     --output build/dex build/cls/com/minis/shiroha/*.class

# 2) 清单与资源
python3 tools/gen_manifest.py build/AndroidManifest.xml
python3 tools/gen_res.py res/resources.arsc

# 3) 打包
python3 tools/pack.py          # 输出 build/app_unsigned.apk

# 4) 签名（自己生成 keystore，不要用别人的）
keytool -genkeypair -keystore ks.p12 -storetype PKCS12 -alias app \
        -keyalg RSA -keysize 2048 -validity 10000 \
        -storepass 你的密码 -keypass 你的密码 -dname "CN=Your Name"
# 用 apksig 的 ApkSigner API 签 v1+v2+v3（见 tools/Sign 示例或 Android 官方文档）
```

想用 Android Studio 也可以：把 `app/src/main/*` 按标准 Gradle 工程摆好，`assets/`、`res/`、`AndroidManifest.xml`（用 `gen_manifest.py` 里的内容改写成普通 XML 即可）都能直接搬。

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

- 题库：`<app>/files/store_shiroha_banks_backup_v1.json`
- 作答/统计/设置：`<app>/files/store_shiroha_new_state_v1.json`
- 没有网络权限，不采集、不上传任何数据。

## 许可

MIT，见 LICENSE。题干内容由使用者自行提供，仓库不附带任何第三方题库。
## 发布记录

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


