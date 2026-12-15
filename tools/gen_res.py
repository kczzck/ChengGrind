#!/usr/bin/env python3
"""生成 resources.arsc（以及编译后的 res/ 二进制资源、R 资源 ID 表）。

用法: python3 gen_res.py [输出 resources.arsc 路径]

有 res_src/ + 可用 aapt2 时（推荐，project 自带工具链）：
    res_src/**            源码 XML（layout / drawable / xml / values）+ ic_launcher.png
    → aapt2 compile / link → res/resources.arsc + res/{layout,drawable,xml}/*.xml
      + build/gen/.../R.java + build/res_ids.txt（给 gen_manifest.py 与 javac 用）

没有 res_src（例如 repo 的精简构建）时退回老逻辑：
    手写最小 arsc，只含 drawable/ic_launcher（resId 0x7f010000）。

aapt2 是 x86-64 二进制；本机是 aarch64 时用 qemu-x86_64 + tools/x86_64-glibc 的
glibc 加载器跑（tools/x86_64-glibc 是首次构建时固化的，不依赖 /tmp）。
"""
import glob
import os
import platform
import re
import shutil
import struct
import subprocess
import sys
import zipfile

ROOT = os.getcwd()
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from axml import StringPool  # noqa: E402

RES_SRC = os.path.join(ROOT, 'res_src')
BUILD = os.path.join(ROOT, 'build')
RES = os.path.join(ROOT, 'res')
QEMU_LIBS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'x86_64-glibc')
HOST = platform.machine()
IS_X86 = HOST in ('x86_64', 'amd64')


def which(name):
    for d in os.environ.get('PATH', '').split(os.pathsep):
        p = os.path.join(d, name)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def android_jar():
    for p in ('/opt/android-sdk/platforms/android-34/android.jar',
              os.path.join(os.path.dirname(os.path.abspath(__file__)), 'android.jar'),
              '/opt/android-sdk/platforms/android-35/android.jar'):
        if os.path.exists(p):
            return p
    return None


def aapt2_cmd():
    """返回可直接执行的 aapt2 命令前缀（list），找不到则 None"""
    bin_path = None
    cands = [os.environ.get('AAPT2'), which('aapt2')]
    cands += sorted(glob.glob('/opt/android-sdk/build-tools/*/aapt2'), reverse=True)
    cands.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'aapt2'))
    for c in cands:
        if c and os.path.isfile(c):
            bin_path = c
            break
    if not bin_path:
        return None
    prefixes = [[bin_path]]
    if not IS_X86:
        qemu = which('qemu-x86_64')
        ld = os.path.join(QEMU_LIBS, 'ld-linux-x86-64.so.2')
        if qemu and os.path.exists(ld):
            prefixes = [[qemu, ld, '--library-path', QEMU_LIBS, bin_path]]
    for pre in prefixes:
        try:
            r = subprocess.run(pre + ['version'], capture_output=True, timeout=120)
            if r.returncode == 0:
                return pre
        except Exception:
            pass
    return None


def write_res_ids(rjava_root):
    ids = {}
    for p in glob.glob(os.path.join(rjava_root, '**', 'R.java'), recursive=True):
        for line in open(p, encoding='utf-8'):
            m = re.search(r'int\s+(\w+)\s*=\s*0x([0-9a-fA-F]+);', line)
            if m:
                ids.setdefault(m.group(1), int(m.group(2), 16))
    if not ids:
        return {}
    os.makedirs(BUILD, exist_ok=True)
    with open(os.path.join(BUILD, 'res_ids.txt'), 'w') as f:
        for k, v in sorted(ids.items()):
            f.write('%s=0x%08x\n' % (k, v))
    return ids


LINK_MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.minis.chenggrind">
    <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34" />
    <application android:label="ChengGrind" />
</manifest>
"""


def build_with_aapt2(a2, out_arsc):
    flat = os.path.join(BUILD, 'res_flat')
    gen = os.path.join(BUILD, 'gen')
    shutil.rmtree(flat, ignore_errors=True)
    shutil.rmtree(gen, ignore_errors=True)
    os.makedirs(flat, exist_ok=True)
    r = subprocess.run(a2 + ['compile', '--no-crunch', '--dir', RES_SRC, '-o', flat],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout + r.stderr)
        return False
    man = os.path.join(BUILD, 'link_manifest.xml')
    os.makedirs(BUILD, exist_ok=True)
    open(man, 'w').write(LINK_MANIFEST)
    jar = android_jar()
    if not jar:
        print('!! 找不到 android.jar，aapt2 link 无法进行')
        return False
    outs = sorted(glob.glob(os.path.join(flat, '*.flat')))
    apk = os.path.join(BUILD, 'res_only.apk')
    r = subprocess.run(a2 + ['link', '-o', apk, '-I', jar, '--manifest', man,
                             '--java', gen, '--custom-package', 'com.minis.chenggrind',
                             '--min-sdk-version', '26', '--target-sdk-version', '34',
                             '--no-version-vectors'] + outs, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout + r.stderr)
        return False
    # 取出资源表与编译后的 res/**（先清掉旧的编译产物，避免源码 XML 混进包）
    os.makedirs(RES, exist_ok=True)
    for sub in ('layout', 'drawable', 'xml', 'values'):
        shutil.rmtree(os.path.join(RES, sub), ignore_errors=True)
    with zipfile.ZipFile(apk) as z:
        for n in z.namelist():
            if n == 'resources.arsc':
                open(out_arsc, 'wb').write(z.read(n))
            elif n.startswith('res/'):
                dst = os.path.join(ROOT, n)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                open(dst, 'wb').write(z.read(n))
    ids = write_res_ids(gen)
    if not ids:
        print('!! 没能从 R.java 解析资源 ID')
        return False
    print('aapt2 ok: arsc %d bytes, %d ids, %d res files'
          % (os.path.getsize(out_arsc), len(ids), len(glob.glob(os.path.join(RES, '**', '*.*'), recursive=True))))
    return True


# ---------------- 退回：手写最小 arsc（只有 ic_launcher） ----------------
def build_fallback(out_arsc):
    def spool(strings):
        p = StringPool()
        p.strings = list(strings)
        p.styles = []
        return p.build()

    FILE_PATH = 'res/drawable/ic_launcher.png'
    glob_pool = spool([FILE_PATH])
    type_pool = spool(['drawable'])
    key_pool = spool(['ic_launcher'])
    entry_count = 1
    spec = struct.pack('<HHIBBHI', 0x0202, 16, 16 + 4 * entry_count, 1, 0, 0, entry_count)
    spec += struct.pack('<I', 0)
    CONFIG = struct.pack('<I', 64) + b'\x00' * 60
    entry = struct.pack('<HHI', 8, 0, 0)
    entry += struct.pack('<HBBI', 8, 0, 0x03, 0)
    header_size = 20 + len(CONFIG)
    entries_start = header_size + 4 * entry_count
    type_size = entries_start + len(entry)
    typ = struct.pack('<HHIBBHII', 0x0201, header_size, type_size, 1, 0, 0, entry_count, entries_start)
    typ += CONFIG + struct.pack('<I', 0) + entry
    pkg_body = type_pool + key_pool + spec + typ
    header = struct.pack('<HHI', 0x0200, 0x120, 0x120) + struct.pack('<I', 0x7f)
    name = 'com.minis.chenggrind'.encode('utf-16-le')[:254]
    header += name + b'\x00' * (256 - len(name))
    header += struct.pack('<IIII', 0x120, 1, 0x120 + len(type_pool), 1)
    header += struct.pack('<I', 0)
    pkg = header + pkg_body
    pkg = pkg[:4] + struct.pack('<I', len(pkg)) + pkg[8:]
    body = glob_pool + pkg
    out = struct.pack('<HHI', 0x0002, 12, 12 + len(body)) + struct.pack('<I', 1) + body
    open(out_arsc, 'wb').write(out)
    os.makedirs(os.path.join(RES, 'drawable'), exist_ok=True)
    src_png = os.path.join(RES_SRC, 'drawable', 'ic_launcher.png')
    if os.path.exists(src_png):
        shutil.copy(src_png, os.path.join(RES, 'drawable', 'ic_launcher.png'))
    os.makedirs(BUILD, exist_ok=True)
    open(os.path.join(BUILD, 'res_ids.txt'), 'w').write(
        'ic_launcher=0x7f010000\ncg_widget_info=0x7f050000\n')
    print('fallback arsc %d bytes（只有 ic_launcher，小组件资源缺失）' % len(out))


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(RES, 'resources.arsc')
    out = os.path.abspath(out)
    if os.path.isdir(RES_SRC) and os.listdir(RES_SRC):
        a2 = aapt2_cmd()
        if a2:
            if build_with_aapt2(a2, out):
                return
            print('!! aapt2 构建失败，退回最小资源表')
        else:
            print('!! 找不到可运行的 aapt2，退回最小资源表')
    else:
        print('!! 没有 res_src/，使用最小资源表')
    build_fallback(out)


if __name__ == '__main__':
    main()