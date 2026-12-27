// Runs in the page's world, before its scripts. Games use Web Audio:
// anything headed to the speakers goes through our booster first.
(() => {
  const makeChain = window.__volumeBoostChain; // from booster.js
  delete window.__volumeBoostChain;
  if (window.__volumeBoostAudio || !makeChain) return;

  const { connect, disconnect } = AudioNode.prototype;
  const LiveContext = AudioContext; // the page may replace the global later
  const chains = new WeakMap(); // context -> its sound chain
  const contexts = new Set(); // weak, so that unused contexts can be freed
  let state = { level: 1, extra: false };

  function chainFor(ctx) {
    let chain = chains.get(ctx);
    if (!chain) {
      chain = makeChain(ctx);
      chains.set(ctx, chain);
      contexts.add(new WeakRef(ctx));
      if (state.level !== 1 || state.extra) chain.set(state);
    }
    return chain;
  }

  // Offline contexts only process data; they make no sound.
  const isSpeaker = (node, target) =>
    node.context instanceof LiveContext && target === node.context.destination;

  AudioNode.prototype.connect = function (target, ...rest) {
    if (!isSpeaker(this, target)) return connect.call(this, target, ...rest);
    connect.call(this, chainFor(this.context).input, ...rest);
    return target;
  };

  AudioNode.prototype.disconnect = function (target, ...rest) {
    if (arguments.length === 0) return disconnect.call(this);
    if (isSpeaker(this, target)) target = chainFor(this.context).input;
    return disconnect.call(this, target, ...rest);
  };

  // Players outside the page's own tree, like new Audio() or Shadow DOM, can't be
  // found by searching the document. We note them when they start, and hand them to
  // shared.js through a DOM event, the only thing that carries an element between worlds.
  const { play } = HTMLMediaElement.prototype;
  const noted = new WeakSet(), hidden = new Set();

  function handOver(el) {
    const root = el.getRootNode();
    if (root === document) return;
    if (root instanceof ShadowRoot && el.isConnected) {
      el.dispatchEvent(new Event('volumeboost-media', { composed: true }));
    } else {
      document.dispatchEvent(new MouseEvent('volumeboost-media', { relatedTarget: el }));
    }
  }

  HTMLMediaElement.prototype.play = function () {
    try {
      if (!noted.has(this) && this.getRootNode() !== document) {
        noted.add(this);
        for (const ref of hidden) if (!ref.deref()) hidden.delete(ref);
        hidden.add(new WeakRef(this));
        // Its file may only be picked after play(), and these events don't reach the document.
        for (const type of ['loadstart', 'playing']) this.addEventListener(type, () => handOver(this));
      }
      if (noted.has(this)) handOver(this);
    } catch { /* never get in the way of the page */ }
    return play.apply(this, arguments);
  };

  document.addEventListener('volumeboost-collect', () => {
    for (const ref of hidden) {
      const el = ref.deref();
      if (el) handOver(el);
      else hidden.delete(ref);
    }
  });

  window.__volumeBoostAudio = next => {
    const changed = next !== null && (next.level !== state.level || next.extra !== state.extra);
    if (changed) state = next;
    let found = 0;
    for (const ref of contexts) {
      const ctx = ref.deref();
      if (!ctx || ctx.state === 'closed') { contexts.delete(ref); continue; }
      if (changed) chains.get(ctx).set(state);
      if (ctx.state === 'running') found++;
    }
    return { ...state, found, blocked: 0, waiting: 0, hook: true };
  };
})();
