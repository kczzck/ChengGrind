import struct, sys

TYPE_XML = 0x0003
CH_STRING = 0x0001
CH_RESMAP = 0x0180
CH_NS_START = 0x0100
CH_NS_END = 0x0101
CH_START = 0x0102
CH_END = 0x0103
CH_CDATA = 0x0104

NO_IDX = 0xFFFFFFFF


class StringPool:
    def __init__(self):
        self.strings = []
        self.styles = []
        self.flags = 0x100  # utf8
        self._utf8 = True

    @classmethod
    def parse(cls, buf, off):
        (typ, hsize, size, scount, stcount, sflags, sstart, ststart) = struct.unpack_from('<HHIIIIII', buf, off)
        p = cls()
        p.flags = sflags
        p._utf8 = bool(sflags & 0x100)
        offs = struct.unpack_from('<%dI' % scount, buf, off + hsize)
        data_off = off + sstart
        for o in offs:
            q = data_off + o
            if p._utf8:
                # char len (utf16 units) then byte len
                l1, q = _uleb(buf, q)
                l2, q = _uleb(buf, q)
                p.strings.append(buf[q:q + l2].decode('utf-8', 'replace'))
            else:
                (l,) = struct.unpack_from('<H', buf, q)
                q += 2
                if l & 0x8000:
                    (l2,) = struct.unpack_from('<H', buf, q)
                    q += 2
                    l = ((l & 0x7FFF) << 16) | l2
                p.strings.append(buf[q:q + l * 2].decode('utf-16-le', 'replace'))
        if stcount:
            soffs = struct.unpack_from('<%dI' % stcount, buf, off + hsize + 4 * scount)
            p._styles_off = (off + ststart, soffs, stcount)
        return p

    def add(self, s):
        if s in self.strings:
            return self.strings.index(s)
        self.strings.append(s)
        return len(self.strings) - 1

    def index(self, s):
        return self.strings.index(s)

    def build(self):
        # encode strings (utf8 pool)
        data = bytearray()
        offs = []
        for s in self.strings:
            offs.append(len(data))
            b = s.encode('utf-8')
            data += _put_uleb(len(s) if all(ord(c) <= 0xFFFF for c in s) else len(s.encode('utf-16-le'))//2)          # length in utf16 code units
            data += _put_uleb(len(b))
            data += b
            data += b'\x00'
        while len(data) % 4:
            data += b'\x00'
        stdata = bytearray()
        stoffs = []
        if self.styles:
            for st in self.styles:
                stoffs.append(len(stdata))
                for name, first, last in st:
                    stdata += struct.pack('<III', name, first, last)
        hsize = 28
        sstart = hsize + 4 * len(self.strings) + 4 * len(self.styles)
        ststart = sstart + len(data) if self.styles else 0
        size = sstart + len(data) + len(stdata)
        out = struct.pack('<HHIIIIII', CH_STRING, hsize, size, len(self.strings), len(self.styles),
                          0x100, sstart, ststart)
        out += struct.pack('<%dI' % len(offs), *offs)
        if self.styles:
            out += struct.pack('<%dI' % len(stoffs), *stoffs)
        out += bytes(data) + bytes(stdata)
        return bytearray(out)


def _uleb(buf, q):
    val = 0
    shift = 0
    while True:
        b = buf[q]
        q += 1
        val |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return val, q


def _put_uleb(v):
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


class Attr:
    __slots__ = ('ns', 'name', 'raw', 'size', 'res0', 'dtype', 'data')

    def __init__(self, ns, name, raw, size, res0, dtype, data):
        self.ns, self.name, self.raw = ns, name, raw
        self.size, self.res0, self.dtype, self.data = size, res0, dtype, data

    def clone(self):
        return Attr(self.ns, self.name, self.raw, self.size, self.res0, self.dtype, self.data)

    def __repr__(self):
        return 'Attr(ns=%d,name=%d,raw=%d,type=0x%02x,data=0x%x)' % (self.ns, self.name, self.raw, self.dtype, self.data)


class Node:
    def __init__(self, kind, line=1, **kw):
        self.kind = kind
        self.line = line
        self.__dict__.update(kw)


def parse(buf):
    (typ, hsize, size) = struct.unpack_from('<HHI', buf, 0)
    assert typ == TYPE_XML, hex(typ)
    off = hsize
    pool = None
    resmap = None
    nodes = []
    while off < size:
        (ctyp, chsize, csize) = struct.unpack_from('<HHI', buf, off)
        if ctyp == CH_STRING:
            pool = StringPool.parse(buf, off)
        elif ctyp == CH_RESMAP:
            n = (csize - chsize) // 4
            resmap = list(struct.unpack_from('<%dI' % n, buf, off + chsize))
        elif ctyp == CH_NS_START:
            line, comment = struct.unpack_from('<II', buf, off + 8)
            prefix, uri = struct.unpack_from('<II', buf, off + 16)
            nodes.append(Node('ns', line, prefix=prefix, uri=uri))
        elif ctyp == CH_NS_END:
            line, comment = struct.unpack_from('<II', buf, off + 8)
            prefix, uri = struct.unpack_from('<II', buf, off + 16)
            nodes.append(Node('nsend', line, prefix=prefix, uri=uri))
        elif ctyp == CH_START:
            line, comment = struct.unpack_from('<II', buf, off + 8)
            ns, name = struct.unpack_from('<II', buf, off + 16)
            astart, asize, acount, ididx, clidx, styidx = struct.unpack_from('<HHHHHH', buf, off + 24)
            base = off + 16 + astart
            attrs = []
            for i in range(acount):
                a = base + i * asize
                ans, aname, araw = struct.unpack_from('<III', buf, a)
                sz, r0, dt, dat = struct.unpack_from('<HBBI', buf, a + 12)
                attrs.append(Attr(ans, aname, araw, sz, r0, dt, dat))
            nodes.append(Node('start', line, ns=ns, name=name, attrs=attrs))
        elif ctyp == CH_END:
            ns, name = struct.unpack_from('<II', buf, off + 16)
            line, comment = struct.unpack_from('<II', buf, off + 8)
            nodes.append(Node('end', line, ns=ns, name=name))
        off += csize
    return pool, resmap, nodes


def build(pool, resmap, nodes):
    body = bytearray()
    for n in nodes:
        if n.kind == 'ns':
            body += struct.pack('<HHIIIII', CH_NS_START, 16, 24, n.line, NO_IDX, n.prefix, n.uri)
        elif n.kind == 'nsend':
            body += struct.pack('<HHIIIII', CH_NS_END, 16, 24, n.line, NO_IDX, n.prefix, n.uri)
        elif n.kind == 'start':
            attrs = bytearray()
            for a in n.attrs:
                attrs += struct.pack('<IIIHBBI', a.ns, a.name, a.raw, a.size, a.res0, a.dtype, a.data)
            csize = 16 + 20 + len(attrs)
            body += struct.pack('<HHIII', CH_START, 16, csize, n.line, NO_IDX)
            body += struct.pack('<IIHHHHHH', n.ns, n.name, 20, 20, len(n.attrs), 0, 0, 0)
            body += attrs
        elif n.kind == 'end':
            body += struct.pack('<HHIIIII', CH_END, 16, 24, n.line, NO_IDX, n.ns, n.name)
    sp = pool.build()
    if resmap is None:
        rm = bytearray()
    else:
        rm = bytearray(struct.pack('<HHI', CH_RESMAP, 8, 8 + 4 * len(resmap)))
        rm += struct.pack('<%dI' % len(resmap), *resmap)
    total = 8 + len(sp) + len(rm) + len(body)
    out = bytearray(struct.pack('<HHI', TYPE_XML, 8, total))
    out += sp + rm + body
    return out


def dump(pool, nodes):
    depth = 0
    for n in nodes:
        if n.kind == 'start':
            print('  ' * depth + '<' + pool.strings[n.name] + ' ' +
                  ' '.join('%s=%r' % (pool.strings[a.name], pool.strings[a.raw] if a.raw != NO_IDX and a.raw < len(pool.strings) else hex(a.data))
                           for a in n.attrs) + '>')
            depth += 1
        elif n.kind == 'end':
            depth -= 1
            print('  ' * depth + '</' + pool.strings[n.name] + '>')
        elif n.kind == 'ns':
            print('  ' * depth + 'xmlns:%s=%s' % (pool.strings[n.prefix], pool.strings[n.uri]))


if __name__ == '__main__':
    buf = open(sys.argv[1], 'rb').read()
    pool, resmap, nodes = parse(buf)
    dump(pool, nodes)