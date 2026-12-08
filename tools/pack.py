import zipfile, struct, zlib, os, sys

# 用法: python3 pack.py [stage目录] [输出apk]
# stage 目录里应有 AndroidManifest.xml、classes.dex、resources.arsc、assets/、res/
BASE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else '.')
OUT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else 'app_unsigned.apk')

files = [
    ('AndroidManifest.xml', BASE + '/AndroidManifest.xml', True),
    ('classes.dex', BASE + '/classes.dex', False),
    ('resources.arsc', BASE + '/resources.arsc', True),
]
assets = BASE + '/assets'
for root, dirs, fs in os.walk(assets):
    for f in sorted(fs):
        p = os.path.join(root, f)
        files.append(('assets/' + os.path.relpath(p, assets), p, False))
for root, dirs, fs in os.walk(BASE + '/res'):
    for f in sorted(fs):
        if f == 'resources.arsc':
            continue
        p = os.path.join(root, f)
        files.append((os.path.relpath(p, BASE), p, False))

buf = bytearray()
central = bytearray()
count = 0
for name, path, stored in files:
    data = open(path, 'rb').read()
    ct = 0 if stored else 8
    raw = data if stored else (lambda c: c.compress(data) + c.flush())(zlib.compressobj(9, zlib.DEFLATED, -15))
    crc = zlib.crc32(data) & 0xFFFFFFFF
    dos_t, dos_d = 0, ((2025 - 1980) << 9) | (1 << 5) | 1
    fn = name.encode('utf-8')
    align = 4 if stored else 1
    extra = b''
    pad = (align - ((len(buf) + 30 + len(fn)) % align)) % align
    if pad:
        pad -= 4
        if pad < 0:
            pad += align
        extra = struct.pack('<HH', 0xCAF0, pad) + b'\x00' * pad
    off = len(buf)
    buf += struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0, ct, dos_t, dos_d, crc,
                       len(raw), len(data), len(fn), len(extra))
    buf += fn + extra + raw
    central += struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, 20, 0, ct, dos_t, dos_d,
                           crc, len(raw), len(data), len(fn), 0, 0, 0, 0, 0, off)
    central += fn
    count += 1

cd = len(buf)
buf += central
buf += struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, count, count, len(central), cd, 0)
open(OUT, 'wb').write(bytes(buf))
print('packed', OUT, len(buf), 'entries', count)