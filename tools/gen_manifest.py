import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tools'))
from axml import build, Node, Attr, NO_IDX, StringPool

ANDROID_NS = 'http://schemas.android.com/apk/res/android'
PKG = 'com.minis.chenggrind'
ACT = 'com.minis.chenggrind.MainActivity'
LABEL = 'ChengGrind'

ATTR_IDS = {
    'theme': 0x01010000,
    'label': 0x01010001,
    'icon': 0x01010002,
    'name': 0x01010003,
    'exported': 0x01010010,
    'configChanges': 0x0101001f,
    'versionCode': 0x0101021b,
    'versionName': 0x0101021c,
    'minSdkVersion': 0x0101020c,
    'targetSdkVersion': 0x01010270,
    'allowBackup': 0x01010280,
    'usesCleartextTraffic': 0x010104ec,
    'maxSdkVersion': 0x01010271,
}

pool = StringPool()
S = pool.strings


def idx(s):
    if s in S:
        return S.index(s)
    S.append(s)
    return len(S) - 1


PREFIX = idx('android')
URI = idx(ANDROID_NS)


def attr(name, value, dtype=0x03):
    ni = idx(name)
    if dtype == 0x01:  # TYPE_REFERENCE：@drawable/ic_launcher
        return Attr(URI, ni, 0xFFFFFFFF, 8, 0, 0x01, value)
    if dtype == 0x03:
        vi = idx(str(value))
        return Attr(URI, ni, vi, 8, 0, 0x03, vi)
    if dtype == 0x12:
        return Attr(URI, ni, 0xFFFFFFFF, 8, 0, 0x12, 0xFFFFFFFF if value else 0)
    if dtype == 0x10:
        return Attr(URI, ni, 0xFFFFFFFF, 8, 0, 0x10, value)
    raise ValueError(dtype)


def plain_attr(name, value):
    ni = idx(name)
    vi = idx(value)
    return Attr(NO_IDX, ni, vi, 8, 0, 0x03, vi)


def start(name, attrs):
    return Node('start', 1, ns=NO_IDX, name=idx(name), attrs=attrs)


def end(name):
    return Node('end', 1, ns=NO_IDX, name=idx(name))


nodes = [
    Node('ns', 1, prefix=PREFIX, uri=URI),
    start('manifest', [
        plain_attr('package', PKG),
        attr('versionCode', 86, 0x10),
        attr('versionName', '2.6.3'),
    ]),
    start('uses-sdk', [attr('minSdkVersion', 26, 0x10), attr('targetSdkVersion', 34, 0x10)]),
    end('uses-sdk'),
    start('uses-permission', [attr('name', 'android.permission.VIBRATE')]),
    end('uses-permission'),
    start('uses-permission', [attr('name', 'android.permission.INTERNET')]),
    end('uses-permission'),
    start('uses-permission', [attr('name', 'android.permission.WRITE_EXTERNAL_STORAGE'),
                              attr('maxSdkVersion', 28, 0x10)]),
    end('uses-permission'),
    start('application', [
        attr('label', LABEL),
        attr('icon', 0x7f010000, 0x01),
        attr('theme', '@android:style/Theme.Material.NoActionBar'),
        attr('allowBackup', True, 0x12),
        attr('usesCleartextTraffic', True, 0x12),
    ]),
    start('activity', [
        attr('name', ACT),
        attr('exported', True, 0x12),
        attr('configChanges', 0x4A0, 0x10),
    ]),
    start('intent-filter', []),
    start('action', [attr('name', 'android.intent.action.MAIN')]),
    end('action'),
    start('category', [attr('name', 'android.intent.category.LAUNCHER')]),
    end('category'),
    end('intent-filter'),
    end('activity'),
    end('application'),
    end('manifest'),
    Node('nsend', 1, prefix=PREFIX, uri=URI),
]

resmap = [ATTR_IDS.get(s, 0) for s in S]
out = build(pool, resmap, nodes)
open(sys.argv[1] if len(sys.argv) > 1 else 'AndroidManifest.xml', 'wb').write(out)
print('manifest', len(out), 'bytes, strings', len(S))