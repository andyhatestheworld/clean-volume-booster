// End-to-end tests: loads the extension in a real Chrome and measures the sound the tab puts out.
//   npm install --no-save playwright
//   node tests/e2e.mjs            (add --headed to watch it; BROWSER=msedge for Edge)
// Fullscreen has its own test, fullscreen.mjs: Playwright itself gets in its way.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = process.env.EXT_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const headed = process.argv.includes('--headed');

// A 440 Hz tone, by default very quiet (0.01), so that 400% is still far from the limiter.
function tone(volume = 0.01, seconds = 20, rate = 44100) {
  const n = seconds * rate, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 440) * volume * 32767), 44 + i * 2);
  return b;
}
const quiet = tone(), loud = tone(0.5);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/tone.wav') {
    const wav = url.searchParams.has('loud') ? loud : quiet;
    const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    if (url.searchParams.has('cors')) headers['access-control-allow-origin'] = '*';
    const [, from] = /bytes=(\d+)-/.exec(req.headers.range ?? '') ?? [];
    if (from) headers['content-range'] = `bytes ${from}-${wav.length - 1}/${wav.length}`;
    const body = wav.subarray(Number(from ?? 0));
    res.writeHead(from ? 206 : 200, { ...headers, 'content-length': body.length });
    return res.end(body);
  }
  if (url.pathname === '/slow') return void setTimeout(() => res.end('late'), 8000);
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>test</title><button id="go">go</button>' + (url.searchParams.get('html') ?? ''));
});
await new Promise(r => server.listen(0, r));
const port = server.address().port;
const A = `http://localhost:${port}`, B = `http://127.0.0.1:${port}`; // two different origins
const pageUrl = (html = '', origin = A) => `${origin}/?html=${encodeURIComponent(html)}`;

// Uses the installed Chrome with a temporary profile; your own profile is not touched.
const context = await chromium.launchPersistentContext('', {
  channel: process.env.BROWSER ?? 'chrome', headless: !headed, viewport: null,
  ignoreDefaultArgs: ['--disable-extensions', '--disable-back-forward-cache', '--mute-audio'],
  args: ['--enable-unsafe-extension-debugging', '--auto-accept-this-tab-capture',
    '--autoplay-policy=document-user-activation-required',
    ...(process.env.BROWSER_LANG ? [`--lang=${process.env.BROWSER_LANG}`] : [])]
});
// Opened before the extension is there, like the tabs of someone who has just installed it.
const early = await context.newPage();
await early.goto(pageUrl('early'));
const cdp = await context.browser().newBrowserCDPSession();
const started = context.waitForEvent('serviceworker');
await cdp.send('Extensions.loadUnpacked', { path: root });
const worker = await started;
const extId = new URL(worker.url()).host;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const errors = [];
let passed = 0, failed = 0;
const only = process.env.ONLY;
const [shard, shards] = (process.env.SHARD ?? '0/1').split('/').map(Number); // e.g. SHARD=0/3 to split the run
let index = 0;

async function test(name, fn) {
  if (only ? !name.includes(only) : index++ % shards !== shard) return;
  const pages = [];
  const t = {
    async open(html, origin) {
      const page = await context.newPage();
      pages.push(page);
      page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
      await page.goto(pageUrl(html, origin), { waitUntil: 'commit' });
      await page.waitForSelector('#go');
      return page;
    },
    // The real popup, pointed at the page under test instead of at its own tab.
    async popup(page, id) {
      const tabId = id ?? await worker.evaluate(async url => (await chrome.tabs.query({})).findLast(t => t.url === url).id, page.url());
      const popup = await context.newPage();
      pages.push(popup);
      popup.on('pageerror', e => errors.push(`${name} (popup): ${e.message}`));
      await popup.addInitScript(id => { chrome.tabs.query = async () => [await chrome.tabs.get(id)]; }, tabId);
      await popup.goto(`chrome-extension://${extId}/popup.html`);
      await sleep(400);
      await page?.bringToFront();
      return Object.assign(popup, {
        tabId,
        set: async v => { await popup.evaluate(v => document.querySelector(`button[data-v="${v}"]`).click(), v);
          // The badge changes last, once the volume is in place.
          const want = await popup.evaluate(() => isPlain(volume()) ? '' : String(percent));
          for (let i = 0; i < 50 && await t.badge(tabId) !== want; i++) await sleep(100);
          await sleep(300);
        },
        text: id => popup.evaluate(id => document.getElementById(id).textContent, id)
      });
    },
    badge: id => worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), id)
  };
  try {
    await worker.evaluate(() => chrome.storage.local.clear());
    await fn(t);
    passed++; console.log('ok   ', name);
  } catch (e) {
    failed++; console.log('FAIL ', name, '\n      ', e.message.split('\n')[0]);
  }
  for (const p of pages) await p.close().catch(() => {});
}

const eq = (got, want, what) => { if (got !== want) throw Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
const near = (got, want, what) => { if (Math.abs(got - want) > want * 0.1 + 0.0005) throw Error(`${what}: got ${got.toFixed(4)}, want about ${want}`); };

// Peak level of what the tab really plays, taken from a capture of the tab itself.
async function peak(page) {
  return page.evaluate(async () => {
    if (!window.meter) {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, preferCurrentTab: true });
      const ctx = new AudioContext(), node = ctx.createAnalyser();
      node.fftSize = 8192;
      ctx.createMediaStreamSource(stream).connect(node);
      await ctx.resume();
      window.meter = node;
    }
    await new Promise(r => setTimeout(r, 600));
    const data = new Float32Array(8192);
    window.meter.getFloatTimeDomainData(data);
    return data.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  });
}
const click = page => page.click('#go');
const audio = (src, attrs = '') => `<audio id="a" loop ${attrs} src="${src}"></audio>`;
const play = page => page.evaluate(() => document.getElementById('a').play());

await test('audio element: 100% untouched, 400% is 4x, back to 100%', async t => {
  const page = await t.open(audio('/tone.wav')); await click(page); await play(page);
  near(await peak(page), 0.01, 'before');
  const popup = await t.popup(page);
  await popup.set(400); near(await peak(page), 0.04, 'at 400%');
  eq(await popup.text('status'), '', 'status'); eq(await t.badge(popup.tabId), '400', 'badge');
  await popup.set(100); near(await peak(page), 0.01, 'back at 100%'); eq(await t.badge(popup.tabId), '', 'badge');
});

await test('quieter than normal: 50% is half, 0% is silent, for players and games', async t => {
  const page = await t.open(audio('/tone.wav')); await click(page); await play(page);
  const popup = await t.popup(page); await popup.set(50);
  near(await peak(page), 0.005, 'player at 50%'); eq(await t.badge(popup.tabId), '50', 'badge');
  await popup.evaluate(() => set(0)); await sleep(500); near(await peak(page), 0, 'player at 0%'); eq(await t.badge(popup.tabId), '0', 'badge');
  await page.evaluate(() => { a.pause(); const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); g.gain.value = 0.01; o.connect(g).connect(c.destination); o.start(); });
  near(await peak(page), 0, 'game at 0%'); await popup.set(50); near(await peak(page), 0.005, 'game at 50%');
  await popup.set(100); near(await peak(page), 0.01, 'back at 100%');
  await popup.evaluate(() => extra.click()); await sleep(500); const loud = await peak(page);
  await popup.set(50); near(await peak(page), loud / 2, 'Extra loud at 50%');
});

await test('a quiet site is remembered too, iframes included', async t => {
  const page = await t.open(`<iframe src="${pageUrl('frame', B)}"></iframe>`); await click(page);
  let popup = await t.popup(page); await popup.evaluate(() => remember.click()); await popup.set(50);
  await page.reload(); await sleep(800);
  eq(await worker.evaluate(async id => [...new Set((await applyBoost({ tabId: id, allFrames: true }, null)).map(f => f.level))].join(' '), popup.tabId), '0.5', 'every frame');
  popup = await t.popup(page); eq(await popup.text('value'), '50%', 'popup');
});

await test('a tab from before the install offers a reload, and works after it', async t => {
  const popup = await t.popup(early); await popup.set(400);
  eq(await popup.evaluate(() => reload.hidden), false, 'reload button hidden');
  await popup.evaluate(() => reload.click()); await sleep(1500);
  eq(await popup.evaluate(() => reload.hidden), true, 'reload button still there');
  await click(early); await early.evaluate(() => { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); g.gain.value = 0.01; o.connect(g).connect(c.destination); o.start(); });
  near(await peak(early), 0.04, 'game at 400%');
});

await test('slider positions, and the warning at high volume', async t => {
  const page = await t.open(audio('/tone.wav')); await click(page); await play(page); const popup = await t.popup(page);
  const slide = async pos => { await popup.evaluate(pos => { slider.value = pos; slider.dispatchEvent(new Event('input')); }, pos); await sleep(300); return popup.text('value'); };
  eq([await slide(0), await slide(19), await slide(20), await slide(21), await slide(90)].join(' '), '0% 95% 100% 110% 800%', 'values');
  eq(await popup.text('status'), await popup.evaluate(() => t('highVolume')), 'warning at 800%');
  await popup.set(400); eq(await popup.text('status'), '', 'no warning at 400%');
  await popup.evaluate(() => extra.click()); await sleep(300); if (!await popup.text('status')) throw Error('no warning for Extra loud at 400%');
});

await test('800% never leaves the 0..1 range', async t => {
  const page = await t.open(audio('/tone.wav?loud')); await click(page); await peak(page); await play(page);
  const popup = await t.popup(page); await popup.set(800);
  const p = await peak(page); if (p < 0.7 || p > 1) throw Error(`peak ${p}`);
});

// Average loudness is what the ear follows; the peak stays under 1 either way.
await test('Extra loud: louder at the same volume, still no clipping, and off again', async t => {
  const page = await t.open(audio('/tone.wav')); await click(page); await peak(page); await play(page);
  const popup = await t.popup(page); await popup.set(200); const before = await peak(page);
  await popup.evaluate(() => extra.click()); await sleep(500);
  const after = await peak(page); if (after < before * 2 || after > 1) throw Error(`from ${before} to ${after}`);
  await popup.set(800); const top = await peak(page); if (top > 1) throw Error(`peak ${top}`);
  await popup.set(100); eq(await t.badge(popup.tabId), '100', 'badge at 100%');
  await popup.evaluate(() => extra.click()); await sleep(500);
  near(await peak(page), 0.01, 'switched off at 100%'); eq(await t.badge(popup.tabId), '', 'badge');
});

await test('Extra loud reaches games, late iframes and remembered sites', async t => {
  const page = await t.open(); await click(page);
  let popup = await t.popup(page);
  await popup.evaluate(() => { remember.click(); extra.click(); }); await popup.set(200);
  await page.evaluate(u => { const c = new AudioContext(); c.createGain().connect(c.destination); const f = document.createElement('iframe'); f.src = u; document.body.append(f); }, pageUrl('frame', B));
  await sleep(800);
  const states = () => worker.evaluate(async id => (await applyBoost({ tabId: id, allFrames: true }, null)).map(f => f.level + (f.extra ? '+' : '')).join(' '), popup.tabId);
  eq(await states(), '2+ 2+ 2+ 2+', 'every frame');
  await page.reload(); await sleep(500); eq(await states(), '2+ 2+', 'after reload');
  popup = await t.popup(page); eq(await popup.evaluate(() => value.textContent + extra.checked), '200%true', 'popup');
  await worker.evaluate(() => chrome.storage.local.set({ 'site:localhost': 3 })); // a plain number, the older format
  await page.reload(); await sleep(500); eq(await states(), '3 3', 'volume saved in the older format');
});

await test('Web Audio (games)', async t => {
  const page = await t.open(); await click(page);
  await page.evaluate(() => { const c = window.c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); g.gain.value = 0.01; o.connect(g).connect(c.destination); o.start(); window.g = g; });
  near(await peak(page), 0.01, 'before');
  const popup = await t.popup(page); await popup.set(400);
  near(await peak(page), 0.04, 'at 400%'); eq(await popup.text('status'), '', 'status');
  await page.evaluate(() => g.disconnect(c.destination)); near(await peak(page), 0, 'after disconnect');
});

await test('Web Audio when the page wraps AudioContext', async t => {
  const page = await t.open(); await click(page);
  await page.evaluate(() => { const N = AudioContext, c = new N(); window.AudioContext = function () { return new N(); }; const o = c.createOscillator(), g = c.createGain(); g.gain.value = 0.01; o.connect(g).connect(c.destination); o.start(); window.AudioContext = N; });
  await page.evaluate(() => { const N = AudioContext; const c = new N(); window.AudioContext = { fake: true }; try { const g = c.createGain(); g.connect(c.destination); } finally { window.AudioContext = N; } });
  const popup = await t.popup(page); await popup.set(400); near(await peak(page), 0.04, 'at 400%');
});

await test('surround output is not folded to stereo at 100%', async t => {
  const page = await t.open(); await click(page);
  const kinds = await page.evaluate(() => { const c = new AudioContext(), seen = []; const make = c.createDynamicsCompressor; c.createDynamicsCompressor = function () { const n = make.call(c); seen.push(n); return n; }; const native = AudioNode.prototype.connect; c.createGain().connect(c.destination); return seen.map(n => [n.threshold.value, n.ratio.value]); });
  if (kinds.some(([, ratio]) => ratio === 1)) throw Error('the limiter sits in the path of a page that was never boosted');
});

await test('new Audio() that is never added to the page', async t => {
  const page = await t.open(); await click(page);
  await page.evaluate(() => { window.s = new Audio('/tone.wav'); s.loop = true; return s.play(); });
  const popup = await t.popup(page); await popup.set(400);
  near(await peak(page), 0.04, 'already playing'); eq(await popup.text('status'), '', 'status');
  await page.evaluate(() => { s.pause(); window.s2 = new Audio('/tone.wav'); return s2.play(); });
  near(await peak(page), 0.04, 'started later');
});

await test('audio inside Shadow DOM', async t => {
  const page = await t.open('<div id="h"></div>'); await click(page);
  await page.evaluate(() => { const r = h.attachShadow({ mode: 'open' }); r.innerHTML = '<audio loop src="/tone.wav"></audio>'; return r.firstChild.play(); });
  const popup = await t.popup(page); await popup.set(400); near(await peak(page), 0.04, 'at 400%');
});

await test('cross-origin without CORS keeps playing and says so', async t => {
  const page = await t.open(audio(`${B}/tone.wav`)); await click(page); await play(page);
  const popup = await t.popup(page); await popup.set(400);
  near(await peak(page), 0.01, 'not silenced'); if (!await popup.text('status')) throw Error('no message');
});

await test('cross-origin with CORS is boosted', async t => {
  const page = await t.open(audio(`${B}/tone.wav?cors`, 'crossorigin="anonymous"')); await click(page); await play(page);
  const popup = await t.popup(page); await popup.set(400); near(await peak(page), 0.04, 'at 400%');
});

await test('empty player that gets a cross-origin file later is not silenced', async t => {
  const page = await t.open('<audio id="a" loop></audio>'); await click(page);
  const popup = await t.popup(page); await popup.set(400);
  await page.evaluate(src => { a.src = src; return a.play(); }, `${B}/tone.wav`);
  near(await peak(page), 0.01, 'level');
});

await test('player created after boosting', async t => {
  const page = await t.open(); await click(page);
  const popup = await t.popup(page); await popup.set(400);
  await page.evaluate(() => { const a = document.createElement('audio'); a.src = '/tone.wav'; a.loop = true; document.body.append(a); return a.play(); });
  near(await peak(page), 0.04, 'at 400%');
});

await test('iframe added after boosting, "remember" off', async t => {
  const page = await t.open(); await click(page);
  const popup = await t.popup(page); await popup.set(400);
  const url = pageUrl(audio('/tone.wav'), B);
  await page.evaluate(u => { const f = document.createElement('iframe'); f.src = u; f.allow = 'autoplay'; document.body.append(f); }, url);
  await sleep(1000);
  const frame = page.frames().find(f => f.url() === url);
  await frame.click('#go'); await frame.evaluate(() => a.play());
  near(await peak(page), 0.04, 'at 400%');
});

await test('remembered volume comes back after a reload', async t => {
  const page = await t.open(audio('/tone.wav')); await click(page);
  let popup = await t.popup(page);
  await popup.evaluate(() => remember.click()); await popup.set(400);
  await page.reload(); await click(page); await play(page); await sleep(500);
  near(await peak(page), 0.04, 'after reload'); eq(await t.badge(popup.tabId), '400', 'badge');
  popup = await t.popup(page); eq(await popup.text('value'), '400%', 'popup');
  await popup.evaluate(() => remember.click());
  await page.reload(); await click(page); await play(page); await sleep(300);
  eq(await t.badge(popup.tabId), '', 'badge once forgotten');
});

await test('badge survives in-page navigation and the back button', async t => {
  const page = await t.open(audio('/tone.wav')); await click(page);
  const popup = await t.popup(page); await popup.set(200);
  await page.evaluate(() => history.pushState({}, '', '/watch?v=2')); await sleep(300);
  eq(await t.badge(popup.tabId), '200', 'after pushState');
  await page.goto(pageUrl('other')); await sleep(300);
  eq(await t.badge(popup.tabId), '', 'on a new page');
  await page.evaluate(() => { history.back(); }); await sleep(1000);
  const level = await worker.evaluate(async id => (await chrome.scripting.executeScript({ target: { tabId: id }, func: () => window.__volumeBoost?.level ?? 1 }))[0].result, popup.tabId);
  eq(await t.badge(popup.tabId), level === 1 ? '' : '200', `badge after back (page level ${level})`);
});

await test('popup answers while the page is still loading', async t => {
  const page = await t.open('<iframe src="/slow"></iframe>' + audio('/tone.wav')); await click(page); await play(page);
  const popup = await t.popup(page); await popup.set(400);
  eq(await t.badge(popup.tabId), '400', 'badge'); near(await peak(page), 0.04, 'at 400%');
});

await test('works without clicking the page first, even with many players', async t => {
  // Running code through Playwright counts as a click, so the page is left alone until the popup did its job.
  const url = pageUrl(audio('/tone.wav').repeat(5)), opened = context.waitForEvent('page');
  const id = await worker.evaluate(async u => (await chrome.tabs.create({ url: u })).id, url);
  const page = await opened; await sleep(500);
  const popup = await t.popup(null, id); await popup.set(400); await sleep(300);
  const [frame] = await worker.evaluate(id => applyBoost({ tabId: id, allFrames: true }, null), id);
  eq(frame.found, 5, 'players boosted after 800 ms');
  await worker.evaluate(id => chrome.tabs.update(id, { active: true }), id);
  await play(page);
  near(await peak(page), 0.04, 'at 400%'); await page.close();
});

await test('links in the footer', async t => {
  const popup = await t.popup(await t.open());
  eq(await popup.evaluate(() => [...document.links].map(a => a.href).join(' ')), 'https://github.com/andyhatestheworld/clean-volume-booster https://buymeacoffee.com/andyeas', 'links');
});

await test('wheel: a notch is 10%, a touchpad swipe does not fly off, inversion works', async t => {
  const page = await t.open(); const popup = await t.popup(page);
  const wheel = (dy, n = 1) => popup.evaluate(([dy, n]) => { for (let i = 0; i < n; i++) document.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, cancelable: true })); }, [dy, n]);
  await wheel(-100); eq(await popup.text('value'), '110%', 'one notch up');
  await wheel(100); eq(await popup.text('value'), '100%', 'one notch down');
  await wheel(100); eq(await popup.text('value'), '95%', 'below normal'); await popup.set(100);
  await wheel(-4, 50); const v = parseInt(await popup.text('value')); if (v < 110 || v > 200) throw Error(`touchpad swipe of 200 px gave ${v}%`);
  await popup.set(100); await popup.evaluate(() => invert.click()); await wheel(100); eq(await popup.text('value'), '110%', 'inverted');
});

await test('browser pages say they are not supported', async t => {
  const page = await context.newPage(); await page.goto('chrome://version');
  const id = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
  const popup = await context.newPage();
  await popup.addInitScript(id => { chrome.tabs.query = async () => [await chrome.tabs.get(id)]; }, id);
  await popup.goto(`chrome-extension://${extId}/popup.html`); await sleep(400);
  const r = await popup.evaluate(() => [document.getElementById('status').textContent, document.getElementById('slider').disabled]);
  await page.close(); await popup.close();
  if (!r[0] || !r[1]) throw Error(JSON.stringify(r));
});

if (process.env.BROWSER_LANG) console.log('texts:', await worker.evaluate(() => [chrome.i18n.getUILanguage(), chrome.i18n.getMessage('volume')]));
if (errors.length) { failed++; console.log('Page errors:\n ' + [...new Set(errors)].join('\n ')); }
console.log(`\n${passed} passed, ${failed} failed`);
await context.close(); server.close();
process.exit(failed ? 1 : 0);
