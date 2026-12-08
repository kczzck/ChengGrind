#!/bin/sh
# ChengGrind 一键构建：不依赖 Android SDK / Gradle，只要 JDK(8+) 和 python3
#
# 需要的 jar 放进 tools/（不随仓库分发，请自行下载）：
#   android.jar   Android SDK 平台包（android-34 或 30 均可）
#   r8.jar        https://maven.google.com/com/android/tools/r8/8.3.37/r8-8.3.37.jar
# 要签名再加：
#   apksig.jar    com.android.tools.build:apksig:8.3.1
# 用法：
#   sh build.sh                          # 只出未签名包 build/app_unsigned.apk
#   KS_PASS=你的密码 KS_ALIAS=app sh build.sh   # 顺便签名到 dist/
# 可用环境变量：KS（keystore 路径，默认 keys/ks.p12）、KS_PASS、KS_ALIAS
set -e
ROOT=$(cd "$(dirname "$0")" && pwd)
APP=$ROOT/app/src/main
T=$ROOT/tools
B=$ROOT/build
STAGE=$B/stage

VER=$(sed -n "s/.*attr('versionName', '\([0-9.]*\)').*/\1/p" "$T/gen_manifest.py" | head -1)
CODE=$(sed -n "s/.*attr('versionCode', \([0-9]*\), 0x10).*/\1/p" "$T/gen_manifest.py" | head -1)

for j in android.jar r8.jar; do
  [ -f "$T/$j" ] || { echo "缺少 $T/$j（见脚本头部说明）"; exit 1; }
done

rm -rf "$B"; mkdir -p "$B/cls" "$B/dex" "$STAGE/build/dex" "$STAGE/res/drawable"

# 1) Java -> dex
javac --release 8 -nowarn -cp "$T/android.jar" -d "$B/cls" \
      "$APP/java/com/minis/chenggrind/MainActivity.java"
java -cp "$T/r8.jar" com.android.tools.r8.D8 --min-api 26 --lib "$T/android.jar" \
     --output "$B/dex" "$B"/cls/com/minis/chenggrind/*.class

# 2) 清单 / 资源表
python3 "$T/gen_manifest.py" "$STAGE/build/AndroidManifest.xml"
python3 "$T/gen_res.py" "$STAGE/res/resources.arsc"

# 3) 组装工程副本（结构同 project/：assets/ res/ build/）
cp -r "$APP/assets" "$STAGE/assets"
cp "$APP/res/drawable/ic_launcher.png" "$STAGE/res/drawable/"
cp "$B/dex/classes.dex" "$STAGE/build/dex/classes.dex"
python3 "$T/pack.py" "$STAGE"
cp "$STAGE/build/app_unsigned.apk" "$B/app_unsigned.apk"

# 4) 签名（可选）
KS=${KS:-$ROOT/keys/ks.p12}
KS_PASS=${KS_PASS:-}
KS_ALIAS=${KS_ALIAS:-app}
if [ -f "$KS" ] && [ -f "$T/apksig.jar" ] && [ -n "$KS_PASS" ]; then
  mkdir -p "$B/sg" "$ROOT/dist"
  javac -nowarn -cp "$T/apksig.jar" -d "$B/sg" "$T/Sign.java"
  java -cp "$T/apksig.jar:$B/sg" Sign "$B/app_unsigned.apk" "$KS" "$KS_ALIAS" "$KS_PASS" \
       "$ROOT/dist/ChengGrind_v$VER.apk"
else
  echo "跳过签名（没有 keystore / apksig.jar / KS_PASS），产物: $B/app_unsigned.apk"
fi

echo "版本 $VER (code $CODE) 构建完成"