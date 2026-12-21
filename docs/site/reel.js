(() => {
  const root = document.querySelector('.reel');
  if (!root) return;
  const entries = [...root.querySelectorAll('.reel-strip a')];
  const play = root.querySelector('.reel-play');
  const art = root.querySelector('.reel-art');
  const text = root.querySelector('.reel-text');
  const status = root.querySelector('.reel-status');
  const progress = root.querySelector('.reel-track div');
  const counter = root.querySelector('.reel-index');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = !reduced.matches && !navigator.connection?.saveData;
  let visible = false;
  let index = 0;
  let timer;
  let version = 0;
  function select(i) {
    index = i;
    entries.forEach((entry, n) => entry.setAttribute('aria-current', String(n === i)));
    counter.textContent = String(i + 1).padStart(2, '0') + ' / ' + entries.length;
  }
  function still() {
    const entry = entries[index];
    art.src = entry.href;
    art.alt = text.textContent = entry.dataset.prompt;
    status.textContent = root.dataset.done;
    root.classList.remove('typing');
    progress.style.transform = 'scaleX(0)';
  }
  function type(i, ticket) {
    select(i);
    const entry = entries[i];
    const letters = Array.from(entry.dataset.prompt);
    const start = performance.now();
    root.classList.add('typing');
    status.textContent = root.dataset.busy;
    const final = new Image();
    final.src = entry.href;
    const tick = () => {
      const ratio = Math.min(1, (performance.now() - start) / 1800);
      text.textContent = letters.slice(0, Math.ceil(letters.length * ratio)).join('');
      if (ratio < 1) timer = setTimeout(tick, 32);
      else {
        root.classList.remove('typing');
        showSteps(entry, ticket);
      }
    };
    tick();
  }
  async function showSteps(entry, ticket) {
    const finish = () => {
      if (version !== ticket) return;
      still();
      timer = setTimeout(() => type((index + 1) % entries.length, ticket), 3800);
    };
    try {
      const response = await fetch('reel/' + entry.dataset.id + '.gif');
      if (!response.ok) throw Error('preview');
      const blob = await response.blob();
      if (version !== ticket) return;
      const url = URL.createObjectURL(blob);
      art.src = url;
      art.alt = entry.dataset.prompt;
      try { await art.decode(); } finally { URL.revokeObjectURL(url); }
      if (version !== ticket) return;
      let step = 0;
      const advance = () => {
        if (++step > 12) return finish();
        progress.style.transform = 'scaleX(' + step / 12 + ')';
        status.textContent = root.dataset.step + ' ' + step + ' / 12';
        timer = setTimeout(advance, 220);
      };
      advance();
    } catch { finish(); }
  }
  function sync(immediate = false) {
    clearTimeout(timer);
    const ticket = ++version;
    root.classList.toggle('running', enabled);
    play.setAttribute('aria-label', enabled ? play.dataset.pause : play.dataset.play);
    still();
    if (!enabled || !visible || document.hidden) return;
    if (immediate) type(index, ticket);
    else timer = setTimeout(() => type((index + 1) % entries.length, ticket), 1800);
  }
  entries.forEach((entry,i) => entry.addEventListener('click', e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    select(i);
    sync(true);
  }));
  play.hidden = false;
  play.addEventListener('click', () => { enabled = !enabled; sync(true); });
  reduced.addEventListener('change', () => { enabled = !reduced.matches; sync(); });
  document.addEventListener('visibilitychange', () => sync());
  new IntersectionObserver(([record]) => {
    visible = record.isIntersecting;
    sync();
  }).observe(root);
})();
