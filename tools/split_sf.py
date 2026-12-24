# Разрезать большой набор звуков на маленькие файлы: один инструмент (программа GM) — один файл.
# Приложение качает только то, что нужно открытой песне.
#   python split_sf.py MuseScore_General_Lite.sf3 ../vendor/alphatab/soundfont/gm
import sys, os, struct, json
from sfread import read, gens
from drum_fill import _chunk, _list, _z

INSTR, SAMPLE = 41, 53

def piano_alias(sf):
    """Рояль весит 15 МБ. Для фона в песне хватает одного слоя и одного канала: 15 -> 4 МБ."""
    names = {h[0].split(b'\0')[0].decode('latin-1'): i for i, h in enumerate(sf['shdr'][:-1])}
    out = {}
    for n, i in names.items():
        if not n.startswith('Piano'): continue
        for cand in (n.replace(' FF ', ' MF ').replace('(R)', '(L)'), n.replace('(R)', '(L)')):
            if cand in names: out[i] = names[cand]; break
    return out

def subset(sf, presets, thin=False):
    """presets: номера пресетов исходника. Возвращает байты sf3."""
    smap, sout, imap, iout = {}, [], {}, []
    alias = piano_alias(sf) if thin else {}
    def sample(i):
        i = alias.get(i, i)
        if i in smap: return smap[i]
        smap[i] = len(sout); sout.append(i)
        if sf['shdr'][i][9] & 6 and i not in alias: sample(sf['shdr'][i][8])
        return smap[i]
    def instr(ii):
        if ii in imap: return imap[ii]
        imap[ii] = len(iout)
        bags = [gens(sf['igen'], sf['ibag'], b) for b in range(sf['inst'][ii][1], sf['inst'][ii + 1][1])]
        iout.append((sf['inst'][ii][0], [[(op, sample(v) if op == SAMPLE else v) for op, v in g] for g in bags]))
        return imap[ii]
    pout = []
    for pi in presets:
        h = sf['phdr'][pi]
        # рояль записан тихо: поднимаем на 12 дБ (генератор 48 — ослабление в сантибелах)
        lift = lambda op, v: max(0, v - 120) if thin and op == 48 else v
        pout.append((h, [[(op, instr(v) if op == INSTR else lift(op, v)) for op, v in gens(sf['pgen'], sf['pbag'], b)] for b in range(h[3], sf['phdr'][pi + 1][3])]))
    smpl = b''; shdr = b''
    for i in sout:
        name, st, en, ls, le, sr, root, corr, link, typ = sf['shdr'][i]
        a = len(smpl); smpl += sf['smpl'][st:en]; b = len(smpl)
        if len(smpl) % 2: smpl += b'\0'
        if i in alias: typ = 0x11  # моно, сжатый
        shdr += _z(name, 20) + struct.pack('<IIIIIBbHH', a, b, ls, le, sr, root, corr, smap.get(link, 0) if typ & 6 else 0, typ)
    shdr += _z(b'EOS', 20) + bytes(26)
    def bagset(items):
        bag = gen = b''; n = 0; starts = []; nb = 0
        for bags in items:
            starts.append(nb)
            for g in bags:
                bag += struct.pack('<HH', n, 0); nb += 1
                for op, v in g: gen += struct.pack('<HH', op, v); n += 1
        return bag + struct.pack('<HH', n, 0), gen + bytes(4), starts, nb
    ibag, igen, ist, inb = bagset([b for _, b in iout])
    pbag, pgen, pst, pnb = bagset([b for _, b in pout])
    inst = b''.join(_z(n, 20) + struct.pack('<H', s) for (n, _), s in zip(iout, ist)) + _z(b'EOI', 20) + struct.pack('<H', inb)
    phdr = b''.join(_z(h[0], 20) + struct.pack('<HHHIII', h[1], h[2], s, 0, 0, 0) for (h, _), s in zip(pout, pst)) + _z(b'EOP', 20) + struct.pack('<HHHIII', 0, 0, pnb, 0, 0, 0)
    info = _list(b'INFO', _chunk(b'ifil', struct.pack('<HH', 3, 1)) + _chunk(b'isng', _z(b'EMU8000', 8)) + _chunk(b'INAM', _z(b'MuseScore General (part)', 64)))
    body = b'sfbk' + info + _list(b'sdta', _chunk(b'smpl', smpl)) + _list(b'pdta', _chunk(b'phdr', phdr) + _chunk(b'pbag', pbag) + _chunk(b'pmod', bytes(10))
        + _chunk(b'pgen', pgen) + _chunk(b'inst', inst) + _chunk(b'ibag', ibag) + _chunk(b'imod', bytes(10)) + _chunk(b'igen', igen) + _chunk(b'shdr', shdr))
    return b'RIFF' + struct.pack('<I', len(body)) + body

def main(src, out):
    sf = read(src); os.makedirs(out, exist_ok=True)
    idx = {(h[2], h[1]): i for i, h in enumerate(sf['phdr'][:-1])}
    total = 0
    jobs = {str(p): [idx[(0, p)]] for p in range(128) if (0, p) in idx and p not in (0, 1, 3)}
    jobs['piano'] = [idx[(0, p)] for p in (0, 1, 3)]
    jobs['drums'] = [idx[(128, 0)]]
    for name, pr in jobs.items():
        b = subset(sf, pr, thin=name == 'piano'); total += len(b)
        open(os.path.join(out, name + '.sf3'), 'wb').write(b)
        if name in ('piano', 'drums', '48', '25'): print(name, round(len(b) / 1e6, 2), 'МБ')
    print('файлов', len(jobs), 'всего', round(total / 1e6, 1), 'МБ; нет программ:', [p for p in range(128) if (0, p) not in idx])

if __name__ == '__main__': main(*sys.argv[1:3])
