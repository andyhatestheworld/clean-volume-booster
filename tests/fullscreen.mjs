// Boosts a playing video, puts it in fullscreen and checks that it covers the whole screen.
// Opens a Chrome window for a few seconds, with a temporary profile. No dependencies:
//   node tests/fullscreen.mjs     (set CHROME to the browser's path if it isn't found)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME ?? [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome'
].find(p => fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<title>fullscreen</title><body style="margin:0"><video id="v" style="width:400px;height:300px;background:#000" onclick="clicked = true; v.requestFullscreen().catch(e => refused = e.message)"></video>');
});
await new Promise(r => server.listen(0, r));
const url = `http://localhost:${server.address().port}`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cvb-'));
const browser = spawn(chrome, [`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--no-default-browser-check', '--mute-audio', '--window-size=1000,800',
  '--disable-features=CalculateNativeWinOcclusion' /* a covered window still counts as visible */, url],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

// The DevTools protocol, directly.
let nextId = 0, buffer = '';
const waiting = new Map();
browser.stdio[4].on('data', data => {
  buffer += data;
  for (let end; (end = buffer.indexOf('\0')) >= 0; buffer = buffer.slice(end + 1)) {
    const { id, result, error } = JSON.parse(buffer.slice(0, end));
    const call = waiting.get(id);
    if (error) call?.reject(Error(error.message)); else call?.resolve(result);
  }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  waiting.set(++nextId, { resolve, reject });
  browser.stdio[3].write(JSON.stringify({ id: nextId, method, params, sessionId }) + '\0');
});
const attach = async match => {
  const { targetInfos } = await send('Target.getTargets');
  return (await send('Target.attachToTarget', { targetId: targetInfos.find(match).targetId, flatten: true })).sessionId;
};
const run = async (session, expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, session);
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
// Waits up to 5 seconds for something to become true.
const until = async (session, expression) => {
  for (let i = 0; i < 50 && !await run(session, expression); i++) await sleep(100);
};

let ok = false;
try {
  await sleep(2000);
  const { id } = await send('Extensions.loadUnpacked', { path: root });
  await sleep(500);
  const page = await attach(t => t.type === 'page' && t.url.startsWith(url));
  await send('Page.reload', {}, page);
  await sleep(1000);
  await run(page, `(async () => {
    const ctx = new AudioContext(), tone = ctx.createOscillator(), out = ctx.createMediaStreamDestination();
    tone.connect(out); tone.start(); v.srcObject = out.stream; await v.play();
  })()`);
  // The popup page, in a tab of its own, does the boosting.
  await send('Target.createTarget', { url: `chrome-extension://${id}/popup.html`, background: true });
  await sleep(700);
  const popup = await attach(t => t.url.endsWith('/popup.html'));
  await until(popup, "typeof applyBoost === 'function'");
  const frames = await run(popup, `chrome.tabs.query({}).then(all => applyBoost({ tabId: all.find(t => t.url?.startsWith('${url}')).id, allFrames: true }, { level: 4, extra: true }))`);
  // Only the video's tab may be left to get the click.
  await send('Page.close', {}, popup);
  await send('Page.bringToFront', {}, page);
  await until(page, "document.visibilityState === 'visible' && document.hasFocus()");
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: 100, y: 100, button: 'left', clickCount: 1 }, page);
  }
  await until(page, '!!document.fullscreenElement && innerHeight === screen.height');
  const [w, h, screenW, screenH, entered] = await run(page, '[innerWidth, innerHeight, screen.width, screen.height, !!document.fullscreenElement]');
  if (!entered) console.log('      ', await run(page, 'JSON.stringify({ clicked: !!window.clicked, refused: window.refused, visible: document.visibilityState, focus: document.hasFocus() })'));
  const boosted = frames.some(f => f.found && f.level === 4);
  ok = boosted && w === screenW && h === screenH;
  console.log(`${ok ? 'ok   ' : 'FAIL '} video ${w}x${h}, screen ${screenW}x${screenH}, entered fullscreen: ${entered}, boosted: ${boosted}`);
} catch (e) {
  console.log('FAIL ', e.message);
}
const closed = new Promise(r => browser.once('exit', r));
send('Browser.close').catch(() => {});
await Promise.race([closed, sleep(5000)]);
server.close();
try {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
} catch { /* a leftover temporary folder is no reason to fail */ }
process.exit(ok ? 0 : 1);
