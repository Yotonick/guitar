# Дополнить живой барабанный набор нотами, которых в нём нет (метроном 33/34, сайдстик, хлопок, перкуссия),
# взяв их из ударной установки MuseScore General (банк 128, программа 0).
import sys, struct
from sfread import read, gens
KEY, VEL, INSTR, SAMPLEID, EXCL = 43, 44, 41, 53, 57
RANGE = (KEY, VEL)
NONADD = {SAMPLEID, INSTR, KEY, VEL, 54, 57, 58, 46, 47, 0, 1, 2, 3, 4, 12, 45, 50}  # не складываются на уровне пресета
def rng(v): return (v & 0xFF, v >> 8)
def isect(a, b): return (max(a[0], b[0]), min(a[1], b[1]))
def s16(v): return v - 65536 if v >= 32768 else v

def flat_preset(sf, pi):
    """Пресет → список зон {key, vel, gens:{op:int16}, sample}"""
    p0, p1 = sf['phdr'][pi][3], sf['phdr'][pi + 1][3]
    out = []; pglob = {}
    for bi in range(p0, p1):
        g = dict(gens(sf['pgen'], sf['pbag'], bi))
        if INSTR not in g:
            if bi == p0: pglob = g
            continue
        pg = {**pglob, **g}
        pk = rng(pg.get(KEY, 0x7F00)); pv = rng(pg.get(VEL, 0x7F00))
        ii = g[INSTR]; i0, i1 = sf['inst'][ii][1], sf['inst'][ii + 1][1]
        iglob = {}
        for bj in range(i0, i1):
            h = dict(gens(sf['igen'], sf['ibag'], bj))
            if SAMPLEID not in h:
                if bj == i0: iglob = h
                continue
            ig = {**iglob, **h}
            k = isect(pk, rng(ig.get(KEY, 0x7F00))); v = isect(pv, rng(ig.get(VEL, 0x7F00)))
            if k[0] > k[1] or v[0] > v[1]: continue
            G = {op: s16(val) for op, val in ig.items() if op not in RANGE and op != SAMPLEID}
            for op, val in pg.items():
                if op in NONADD: continue
                G[op] = G.get(op, 0) + s16(val)
            out.append({'key': k, 'vel': v, 'gens': G, 'sample': h[SAMPLEID]})
    return out

def main(live_path, muse_path, out_path):
    L = read(live_path); M = read(muse_path)
    # живой набор: все пресеты указывают на один инструмент
    lz = flat_preset(L, 0)
    have = set()
    for z in lz: have.update(range(z['key'][0], z['key'][1] + 1))
    std = next(i for i, h in enumerate(M['phdr'][:-1]) if h[2] == 128 and h[1] == 0)
    mz = [z for z in flat_preset(M, std) if z['key'][0] == z['key'][1] and z['key'][0] not in have
          or (z['key'][0] != z['key'][1] and not have & set(range(z['key'][0], z['key'][1] + 1)))]
    # узкие зоны, частично перекрывающие живые ноты, режем по нотам
    extra = [z for z in flat_preset(M, std) if z not in mz and z['key'][0] != z['key'][1]]
    for z in extra:
        for k in range(z['key'][0], z['key'][1] + 1):
            if k not in have: mz.append({**z, 'key': (k, k)})
    added = sorted({k for z in mz for k in range(z['key'][0], z['key'][1] + 1)})
    # сэмплы: живые + нужные из MuseScore (с парой стерео, если есть)
    samples = []  # (name, bytes, sr, root, corr, type, link_old, src, old_index, loops)
    def take(sf, src, idx, memo):
        if (src, idx) in memo: return memo[(src, idx)]
        name, st, en, ls, le, sr, root, corr, link, typ = sf['shdr'][idx]
        memo[(src, idx)] = len(samples)
        samples.append(dict(name=name, data=sf['smpl'][st:en], sr=sr, root=root, corr=corr, type=typ, link=link, src=src, ls=ls, le=le))
        if typ & 6:  # стерео пара
            take(sf, src, link, memo)
        return memo[(src, idx)]
    memo = {}
    for z in lz: z['sample'] = take(L, 'L', z['sample'], memo)
    used_excl = {z['gens'].get(EXCL, 0) for z in lz}
    for z in mz:
        z['sample'] = take(M, 'M', z['sample'], memo)
        if z['gens'].get(EXCL): z['gens'][EXCL] += 40
    for s in samples:
        if s['type'] & 6: s['link'] = memo[(s['src'], s['link'])]
        else: s['link'] = 0
    write(out_path, L, samples, lz + mz)
    print('добавлены ноты:', added)

def _chunk(tag, data):
    if len(data) % 2: data += b'\0'
    return tag + struct.pack('<I', len(data)) + data
def _list(tag, data): return _chunk(b'LIST', tag + data)
def _z(s, n): return (s if isinstance(s, bytes) else s.encode())[:n].ljust(n, b'\0')

def write(path, L, samples, zones):
    smpl = b''; shdr = b''
    for s in samples:
        st = len(smpl); smpl += s['data']; en = len(smpl)
        if len(smpl) % 2: smpl += b'\0'
        shdr += _z(s['name'], 20) + struct.pack('<IIIIIBbHH', st, en, s['ls'], s['le'], s['sr'], s['root'], s['corr'], s['link'], s['type'])
    shdr += _z(b'EOS', 20) + bytes(26)
    inst = _z(b'MuldjordKit+GM', 20) + struct.pack('<H', 0); ibag = b''; igen = b''; gi = 0
    for z in zones:
        ibag += struct.pack('<HH', gi, 0)
        g = struct.pack('<HBB', KEY, *z['key']) + struct.pack('<HBB', VEL, *z['vel'])
        for op, val in sorted(z['gens'].items()):
            g += struct.pack('<Hh', op, max(-32768, min(32767, int(val))))
        g += struct.pack('<HH', SAMPLEID, z['sample'])
        igen += g; gi += len(g) // 4
    inst += _z(b'EOI', 20) + struct.pack('<H', len(zones))
    ibag += struct.pack('<HH', gi, 0); igen += struct.pack('<HH', 0, 0)
    phdr = b''; pbag = b''; pgen = b''
    progs = [h for h in L['phdr'][:-1]]
    for i, h in enumerate(progs):
        phdr += _z(h[0], 20) + struct.pack('<HHHIII', h[1], h[2], i, 0, 0, 0)
        pbag += struct.pack('<HH', i, 0); pgen += struct.pack('<HH', INSTR, 0)
    phdr += _z(b'EOP', 20) + struct.pack('<HHHIII', 0, 0, len(progs), 0, 0, 0)
    pbag += struct.pack('<HH', len(progs), 0); pgen += struct.pack('<HH', 0, 0)
    info = _list(b'INFO', _chunk(b'ifil', struct.pack('<HH', 3, 1)) + _chunk(b'isng', _z(b'EMU8000', 8)) + _chunk(b'INAM', _z(b'Drums Live + GM perc', 64)))
    sdta = _list(b'sdta', _chunk(b'smpl', smpl))
    pdta = _list(b'pdta', _chunk(b'phdr', phdr) + _chunk(b'pbag', pbag) + _chunk(b'pmod', bytes(10)) + _chunk(b'pgen', pgen)
                 + _chunk(b'inst', inst) + _chunk(b'ibag', ibag) + _chunk(b'imod', bytes(10)) + _chunk(b'igen', igen) + _chunk(b'shdr', shdr))
    body = b'sfbk' + info + sdta + pdta
    open(path, 'wb').write(b'RIFF' + struct.pack('<I', len(body)) + body)

if __name__ == '__main__': main(*sys.argv[1:4])
