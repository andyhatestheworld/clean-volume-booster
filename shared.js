// Shared by the popup and the background worker.

// The volume of a tab is { level, extra }: level 0 is silent, 1 is 100%, 8 is 800%, extra is the "Extra loud" switch.

// Runs in the page (every frame), after booster.js. next = null means read only.
// We use Web Audio on <video>/<audio> elements, not tabCapture,
// so fullscreen stays real fullscreen.
async function boost(next) {
  const s = (window.__volumeBoost ??= { level: 1, extra: false });

  if (!s.apply) {
    const sources = new WeakMap(); // element -> its audio source
    const noted = new WeakSet(), hidden = new Set(); // elements a search can't find (weak)
    const active = () => s.level !== 1 || s.extra;
    let ctx, chain;

    const note = el => {
      if (!(el instanceof HTMLMediaElement) || noted.has(el)) return;
      noted.add(el);
      hidden.add(new WeakRef(el));
    };

    const allMedia = () => {
      const media = new Set(document.querySelectorAll('video, audio'));
      for (const ref of hidden) {
        const el = ref.deref();
        if (el) media.add(el);
        else hidden.delete(ref);
      }
      return media;
    };

    // A cross-origin file without CORS would go silent: leave it alone.
    const isForeign = el => /^https?:/.test(el.currentSrc) && !el.crossOrigin &&
      new URL(el.currentSrc).origin !== location.origin;

    s.apply = async () => {
      let found = 0, blocked = 0;
      const fresh = [];
      for (const el of allMedia()) {
        if (sources.has(el)) found++;
        // Without a file yet, we can't tell if it's safe. 'playing' brings us back.
        else if (!active() || !(el.currentSrc || el.srcObject)) continue;
        else if (isForeign(el)) blocked++;
        else fresh.push(el);
      }
      if (fresh.length) {
        if (!ctx) {
          ctx = new AudioContext();
          chain = window.__volumeBoostChain(ctx);
        }
        if (ctx.state !== 'running') {
          await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 300))]);
        }
        // Connecting to a suspended context would cut the sound.
        if (ctx.state !== 'running') return { found, blocked, waiting: fresh.length };
        for (const el of fresh) {
          if (!sources.has(el)) {
            try {
              const source = ctx.createMediaElementSource(el);
              source.connect(chain.input);
              sources.set(el, source);
            } catch {
              blocked++; // another script already took over the audio
              continue;
            }
          }
          found++;
        }
      }
      chain?.set(s);
      return { found, blocked, waiting: 0 };
    };

    // Catch players started later.
    const started = e => {
      note(e.relatedTarget ?? e.composedPath()[0]);
      if (active()) s.apply();
    };
    for (const type of ['play', 'playing', 'volumeboost-media']) {
      document.addEventListener(type, started, true);
    }
    // In case the browser wants a page gesture before audio.
    for (const type of ['pointerdown', 'pointerup', 'keydown']) {
      document.addEventListener(type, () => {
        if (active() && ctx?.state !== 'running') s.apply();
      }, true);
    }
  }

  document.dispatchEvent(new Event('volumeboost-collect')); // see hook.js
  if (next) Object.assign(s, next);
  return { level: s.level, extra: s.extra, ...(await s.apply()) };
}

// Applies the volume in the given frames: <video>/<audio> and Web Audio (hook.js).
async function applyBoost(target, next) {
  const now = { target, injectImmediately: true }; // don't wait for slow pages
  await chrome.scripting.executeScript({ ...now, files: ['booster.js'] });
  const results = await Promise.all([
    chrome.scripting.executeScript({ ...now, args: [next], func: boost }),
    chrome.scripting.executeScript({
      ...now, world: 'MAIN', args: [next],
      func: n => window.__volumeBoostAudio?.(n) ?? null
    })
  ]);
  return results.flat().filter(r => r.result).map(r => ({ ...r.result, frameId: r.frameId }));
}

const isPlain = v => v.level === 1 && !v.extra;

// The main page always has the tab's volume; iframes follow it.
const volumeOf = frames => {
  const { level, extra } = frames.find(f => !f.frameId) ?? { level: 1, extra: false };
  return { level, extra };
};

// Storage key for a site's volume, and what is under it.
const siteKey = url => 'site:' + (new URL(url).hostname || url);
const readSaved = saved => saved ? { level: Math.min(8, saved.level ?? saved), extra: !!saved.extra } : null;

// The badge is also how new frames learn the tab's volume (see background.js).
// Blue is a normal boost, orange is Extra loud, gray is quieter than normal.
async function showBadge(tabId, volume) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: volume.extra ? '#ff9500' : volume.level < 1 ? '#8e8e93' : '#007aff' });
  await chrome.action.setBadgeText({ tabId, text: isPlain(volume) ? '' : String(Math.round(volume.level * 100)) });
}

async function readBadge(tabId) {
  const text = await chrome.action.getBadgeText({ tabId });
  if (!text) return null;
  const [red] = await chrome.action.getBadgeBackgroundColor({ tabId });
  return { level: Number(text) / 100, extra: red === 255 };
}
