// Экран не гаснет, пока есть хотя бы одна причина (играет песня, идёт практика, слушает тюнер…)
const why = new Set();
let lock = null;
async function sync() {
  if (!navigator.wakeLock) return;
  if (why.size && !lock && !document.hidden) {
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
      if (!why.size) lock.release();
    } catch (e) { lock = null; }
  } else if (!why.size && lock) lock.release().catch(() => {});
}
export function keepAwake(reason, on) {
  on ? why.add(reason) : why.delete(reason);
  sync();
}
document.addEventListener('visibilitychange', sync); // система снимает блокировку, когда приложение свёрнуто
