import struct
def chunks(b, off, end):
    while off < end:
        tag = b[off:off+4]; n = struct.unpack('<I', b[off+4:off+8])[0]
        yield tag, off+8, n
        nxt = off + 8 + n
        if (n & 1) and b[nxt:nxt+4] not in (b'LIST', b'smpl', b'sm24') and b[nxt+1:nxt+5] in (b'LIST', b'smpl', b'sm24', b'phdr', b'pbag', b'pmod', b'pgen', b'inst', b'ibag', b'imod', b'igen', b'shdr'): nxt += 1
        elif (n & 1) and b[nxt:nxt+4] not in (b'LIST',b'phdr',b'pbag',b'pmod',b'pgen',b'inst',b'ibag',b'imod',b'igen',b'shdr',b'smpl',b'sm24'): nxt += 1
        off = nxt
def read(path):
    b = open(path,'rb').read()
    assert b[:4]==b'RIFF' and b[8:12]==b'sfbk'
    C = {}
    for tag, o, n in chunks(b, 12, len(b)):
        if tag == b'LIST':
            for t2, o2, n2 in chunks(b, o+4, o+n): C[t2] = b[o2:o2+n2]
    def recs(tag, fmt, size): d=C[tag]; return [struct.unpack(fmt, d[i:i+size]) for i in range(0, len(d)-size+1, size)]
    phdr = recs(b'phdr','<20sHHHIII',38); pbag=recs(b'pbag','<HH',4); pgen=recs(b'pgen','<HH',4)
    inst = recs(b'inst','<20sH',22); ibag=recs(b'ibag','<HH',4); igen=recs(b'igen','<HH',4)
    shdr = recs(b'shdr','<20sIIIIIBbHH',46)
    return dict(raw=b, smpl=C[b'smpl'], phdr=phdr, pbag=pbag, pgen=pgen, inst=inst, ibag=ibag, igen=igen, shdr=shdr)
def gens(genlist, bags, bi):
    out = []
    for gi in range(bags[bi][0], bags[bi+1][0]):
        op, amt = genlist[gi]; out.append((op, amt))
    return out
def zones_of(sf, bags, genlist, b0, b1, term):
    zs=[]; glob=None
    for bi in range(b0, b1):
        g = gens(genlist, bags, bi)
        if not any(op==term for op,_ in g):
            if bi==b0: glob=g
            continue
        zs.append(g)
    return glob or [], zs
