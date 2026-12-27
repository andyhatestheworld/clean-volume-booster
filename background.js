importScripts('shared.js');

// The volume remembered for the site in the address bar, for its iframes too.
async function savedFor(tab) {
  const key = siteKey(tab.url);
  return readSaved((await chrome.storage.local.get(key))[key]);
}

async function restore({ tab, frameId, documentId }) {
  // An iframe that loads later follows its tab, even if nothing is saved.
  const volume = (frameId && await readBadge(tab.id)) || await savedFor(tab);
  if (!volume || isPlain(volume)) return; // nothing to apply at 100%
  await applyBoost({ tabId: tab.id, documentIds: [documentId] }, volume);
  await showBadge(tab.id, volume);
}

// Back/forward brings a page back as it was, but without its badge.
async function resume({ tab }) {
  const frames = await applyBoost({ tabId: tab.id, allFrames: true }, await savedFor(tab));
  await showBadge(tab.id, volumeOf(frames));
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!sender.tab?.url) return;
  const action = { restore, resume }[message];
  action?.(sender).catch(() => {}); // tab closed or page is protected
});
