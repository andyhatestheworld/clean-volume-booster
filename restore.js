// Each new frame asks for its volume.
const ask = message => chrome.runtime.sendMessage(message).catch(() => {}); // extension was reloaded

// A page loaded ahead of time isn't in the tab yet.
if (document.prerendering) document.addEventListener('prerenderingchange', () => ask('restore'), { once: true });
else ask('restore');

if (window === top) window.addEventListener('pageshow', e => e.persisted && ask('resume'));
