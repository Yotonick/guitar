// «Разбор по фразам»: кусок делится на фразы по 1–2 такта. Каждая учится медленно, потом быстрее,
// потом склеивается со всеми предыдущими. Без микрофона: «Чисто» и «Сложно» нажимает сам игрок.
const SPEEDS = [0.5, 0.65, 0.8, 0.9, 1];

export function planLesson(bars, a, b) {
  const phrases = [];
  let i = a;
  while (i <= b) {
    if (bars[i].kind === 'rest') { i++; continue; }
    // простые такты учим парами, трудные по одному
    const pair = i < b && bars[i + 1].kind !== 'rest' && bars[i].hard < 0.45 && bars[i + 1].hard < 0.45;
    phrases.push({ a: i, b: pair ? i + 1 : i, hard: Math.max(bars[i].hard, pair ? bars[i + 1].hard : 0) });
    i += pair ? 2 : 1;
  }
  const steps = [];
  phrases.forEach((p, k) => {
    // лёгкую фразу не заставляем играть на 50%
    const ladder = p.hard < 0.25 ? [0.7, 0.9, 1] : p.hard < 0.5 ? [0.6, 0.8, 1] : SPEEDS;
    ladder.forEach((v) => steps.push({ kind: 'phrase', k, a: p.a, b: p.b, speed: v }));
    if (k > 0) {
      const from = Math.max(0, k - 3); // склеиваем с тремя прошлыми, а весь кусок — в конце
      [0.7, 1].forEach((v) => steps.push({ kind: 'join', k, a: phrases[from].a, b: p.b, speed: v }));
    }
  });
  if (phrases.length > 1) [0.7, 0.85, 1].forEach((v) => steps.push({ kind: 'all', k: phrases.length - 1, a: phrases[0].a, b: phrases[phrases.length - 1].b, speed: v }));
  return { phrases, steps };
}
