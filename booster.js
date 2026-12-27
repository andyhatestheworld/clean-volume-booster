// The sound chain, one per AudioContext. Loaded in the page's world for hook.js
// and in the extension's own world for shared.js.
globalThis.__volumeBoostChain ??= (() => {
  if (!globalThis.AudioNode) return null;
  const { connect, disconnect } = AudioNode.prototype; // before hook.js changes them

  // Connects the nodes one after another and returns the first.
  const chain = (...nodes) => {
    nodes.reduce((from, to) => (connect.call(from, to), to));
    return nodes[0];
  };

  const compressor = (ctx, threshold, ratio, knee, attack, release) => {
    const node = ctx.createDynamicsCompressor();
    Object.entries({ threshold, ratio, knee, attack, release }).forEach(([k, v]) => (node[k].value = v));
    return node;
  };

  const filter = (ctx, type, frequency, q, gain = 0) => {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.gain.value = gain;
    return node;
  };

  // Holds the peaks back so loud parts don't clip.
  const limiter = (ctx, end) => chain(compressor(ctx, -3, 20, 0, 0.003, 0.25), end);

  // Extra loud: peaks can't go any higher, so everything else is brought up to them.
  const extraLoud = (ctx, end) => {
    const drive = ctx.createGain();
    drive.gain.value = 1.6;
    const softClip = ctx.createWaveShaper();
    softClip.curve = Float32Array.from({ length: 2049 }, (_, i) => Math.tanh(1.5 * (i / 1024 - 1)) / Math.tanh(1.5) * 0.98);
    softClip.oversample = '2x';
    return chain(
      filter(ctx, 'highpass', 100, 0.7), // deep bass takes up room without sounding loud
      filter(ctx, 'peaking', 3000, 0.7, 4), // the ear is most sensitive around here
      compressor(ctx, -30, 4, 10, 0.005, 0.15), // quiet parts come closer to the loud ones
      drive,
      compressor(ctx, -3, 20, 0, 0.001, 0.1),
      softClip,
      end
    );
  };

  // input (above 100%) -> limiter, Extra loud or nothing -> output (below 100%) -> speakers
  return ctx => {
    const input = ctx.createGain(), output = chain(ctx.createGain(), ctx.destination);
    let current, normal, extra, timer;

    const route = target => {
      if (current === target) return;
      if (current) disconnect.call(input);
      connect.call(input, target);
      current = target;
    };
    route(output);

    const glide = (node, value) => node.gain.setTargetAtTime(value, ctx.currentTime, 0.015); // no clicks or pops

    return {
      input,
      set(state) {
        const shaped = state.level > 1 || state.extra;
        clearTimeout(timer);
        if (state.extra) route(extra ??= extraLoud(ctx, output));
        else if (shaped) route(normal ??= limiter(ctx, output));
        // Up to 100% the sound skips the limiter, once the gain has come down.
        else timer = setTimeout(route, 150, output);
        // The limiter adds 1.71 dB (x1.2176) of its own; take it out so 400% means 400%.
        glide(input, shaped ? Math.max(1, state.level) / 1.2176 : 1);
        glide(output, Math.min(1, state.level));
      }
    };
  };
})();
