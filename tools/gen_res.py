"""生成最小 resources.arsc（一个 drawable 条目：ic_launcher）"""
import struct, sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tools'))
from axml import StringPool


def spool(strings, styles=None):
    p = StringPool()
    p.strings = list(strings)
    p.styles = styles or []
    return p.build()


PKG = 'com.minis.shiroha'
FILE_PATH = 'res/drawable/ic_launcher.png'
TYPE_NAME = 'drawable'
ENTRY_NAME = 'ic_launcher'

# 1) 全局字符串池：存放文件路径
glob = spool([FILE_PATH])
glob_str_index = 0

# 2) 包内的类型池 / 键池
type_pool = spool([TYPE_NAME])
key_pool = spool([ENTRY_NAME])

# 3) typeSpec
entry_count = 1
spec = struct.pack('<HHIBBHI', 0x0202, 16, 16 + 4 * entry_count, 1, 0, 0, entry_count)
spec += struct.pack('<I', 0)  # 该条目的 config flags

# 4) type chunk
CONFIG = struct.pack('<I', 64) + b'\x00' * 60     # ResTable_config，默认配置
entry = struct.pack('<HHI', 8, 0, 0)               # ResTable_entry size=8, flags=0, key=0
entry += struct.pack('<HBBI', 8, 0, 0x03, glob_str_index)  # Res_value, TYPE_STRING
header_size = 20 + len(CONFIG)
entries_start = header_size + 4 * entry_count
type_size = entries_start + len(entry)
typ = struct.pack('<HHIBBHII', 0x0201, header_size, type_size, 1, 0, 0, entry_count, entries_start)
typ += CONFIG
typ += struct.pack('<I', 0)          # 条目偏移
typ += entry

# 5) package
pkg_body = type_pool + key_pool + spec + typ
header = struct.pack('<HHI', 0x0200, 0x120, 0x120)          # type, headerSize, size(占位)
header += struct.pack('<I', 0x7f)                            # id
name = PKG.encode('utf-16-le')[:254]
header += name + b'\x00' * (256 - len(name))                 # 128 个 u16
type_off = 0x120
key_off = 0x120 + len(type_pool)
header += struct.pack('<IIII', type_off, 1, key_off, 1)
header += struct.pack('<I', 0)                               # typeIdOffset
assert len(header) == 0x120, len(header)
pkg = header + pkg_body
pkg = pkg[:4] + struct.pack('<I', len(pkg)) + pkg[8:]

# 6) 总表
body = glob + pkg
out = struct.pack('<HHI', 0x0002, 12, 12 + len(body))
out += struct.pack('<I', 1)
out += body

path = sys.argv[1] if len(sys.argv) > 1 else 'resources.arsc'
open(path, 'wb').write(out)
print('arsc', len(out), 'bytes; resId=0x7f010000')