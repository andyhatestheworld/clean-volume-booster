const $ = id => document.getElementById(id);
const slider = $('slider'), value = $('value'), status = $('status');
const extra = $('extra'), remember = $('remember'), invert = $('invert');
const reload = $('reload');

// Slider positions: 0 to 100% in steps of 5, then up to 800% in steps of 10.
const toPercent = pos => pos <= 20 ? pos * 5 : pos * 10 - 100;
const toPosition = p => Math.round(p <= 100 ? p / 5 : p / 10 + 10);
const LAST = Number(slider.max);

// Texts follow the browser's language (see _locales).
const t = name => chrome.i18n.getMessage(name);
document.documentElement.lang = chrome.i18n.getUILanguage();
document.querySelectorAll('[data-i18n]').forEach(el => (el.textContent = t(el.dataset.i18n)));
slider.setAttribute('aria-label', t(slider.dataset.i18nLabel));

let percent = 100;
const volume = () => ({ level: percent / 100, extra: extra.checked });

let tab, key, timer;
let touched = false; // the user moved something before the first read came back

function show(p) {
  percent = p;
  slider.value = toPosition(p);
  slider.setAttribute('aria-valuetext', p + '%');
  slider.style.setProperty('--p', toPosition(p) / LAST * 100 + '%');
  value.textContent = p + '%';
  document.querySelectorAll('button[data-v]').forEach(b =>
    b.classList.toggle('active', Number(b.dataset.v) === p));
}

// Save immediately so the value isn't lost if the popup closes.
function save() {
  if (remember.checked) chrome.storage.local.set({ [key]: volume() });
  else chrome.storage.local.remove(key);
}

function unsupported() {
  document.querySelectorAll('input:not(#invert), button').forEach(el => (el.disabled = true));
  status.textContent = t('unsupported');
}

// What to tell the user, most important first.
function message(frames, { level, extra }) {
  const sum = prop => frames.reduce((total, f) => total + f[prop], 0);
  // Tabs opened before the extension was installed miss hook.js until a reload.
  const outdated = !frames.some(f => f.hook && !f.frameId);
  reload.hidden = true;
  status.classList.remove('warning');
  if (isPlain({ level, extra })) return '';
  if (!sum('found')) {
    if (sum('waiting')) return t('clickToActivate');
    if (sum('blocked')) return t('blocked');
    if (!outdated) return t('noMedia');
    reload.hidden = false;
    return '';
  }
  if (level <= (extra ? 2 : 4)) return '';
  status.classList.add('warning');
  return t('highVolume');
}

async function run(next) {
  try {
    const frames = await applyBoost({ tabId: tab.id, allFrames: true }, next);
    if (!next && touched) return;
    const current = next ?? volumeOf(frames);
    if (!next) {
      extra.checked = current.extra;
      show(Math.round(current.level * 100));
    }
    await showBadge(tab.id, current);
    status.textContent = message(frames, current);
  } catch {
    unsupported();
  }
}

// At most one call every 40 ms; the last value is always applied.
function set(p) {
  if (slider.disabled || !key) return;
  touched = true;
  show(p);
  save();
  timer ??= setTimeout(() => {
    timer = undefined;
    run(volume());
  }, 40);
}

slider.addEventListener('input', () => set(toPercent(Number(slider.value))));
document.querySelectorAll('button[data-v]').forEach(b =>
  b.addEventListener('click', () => set(Number(b.dataset.v))));

// One wheel notch is one step. Touchpads send many tiny moves instead, so we add those up.
let scrolled = 0;
document.addEventListener('wheel', e => {
  e.preventDefault();
  scrolled += e.deltaY;
  if (Math.abs(scrolled) < 40) return;
  const step = (scrolled < 0 ? 1 : -1) * (invert.checked ? -1 : 1);
  scrolled = 0;
  set(toPercent(Math.min(LAST, Math.max(0, toPosition(percent) + step))));
}, { passive: false });

// Reload, then set the same volume again once the page is back.
reload.addEventListener('click', () => {
  reload.hidden = true;
  chrome.tabs.onUpdated.addListener(function done(id, { status: loading }) {
    if (id !== tab.id || loading !== 'complete') return;
    chrome.tabs.onUpdated.removeListener(done);
    run(volume());
  });
  chrome.tabs.reload(tab.id);
});

extra.addEventListener('change', () => set(percent));
remember.addEventListener('change', save);
invert.addEventListener('change', () => chrome.storage.local.set({ invertWheel: invert.checked }));

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Browser internal pages don't expose their address.
  try { key = siteKey(tab.url); } catch { return unsupported(); }
  const stored = await chrome.storage.local.get([key, 'invertWheel']);
  invert.checked = !!stored.invertWheel;
  const saved = readSaved(stored[key]);
  remember.checked = !!saved;
  if (saved) {
    extra.checked = saved.extra;
    show(Math.round(saved.level * 100));
  }
  run(saved && !isPlain(saved) ? volume() : null);
})();
