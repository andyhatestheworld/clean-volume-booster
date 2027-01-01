<p align="center"><img src="docs/banner.svg" alt="clean-volume-booster: louder tabs" width="100%"></p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/clean-volume-booster/gnpiefpnmcjffacipldmiigmflhkjdim"><img src="docs/badges/store.svg" alt="Install from the Chrome Web Store"></a>
  <a href="LICENSE"><img src="docs/badges/license.svg" alt="License: MIT"></a>
  <img src="docs/badges/manifest.svg" alt="Manifest V3">
  <img src="docs/badges/dependencies.svg" alt="Dependencies: none">
  <img src="docs/badges/tracking.svg" alt="Tracking: none">
  <img src="docs/badges/languages.svg" alt="28 languages">
</p>

# Clean Volume Booster

A browser extension that makes any tab louder, up to 800%. For Chrome, Edge, Brave, Opera, Opera GX, Vivaldi, Arc and other Chromium browsers. It works on videos, music and browser games, and **fullscreen stays real fullscreen**. No ads, no account, no tracking.

**[Install it from the Chrome Web Store](https://chromewebstore.google.com/detail/clean-volume-booster/gnpiefpnmcjffacipldmiigmflhkjdim)**: one click, free, and it updates by itself.

> If this made something finally loud enough, consider leaving a star - it helps others find it.

Most volume boosters record the whole tab and play it back louder. Chrome treats a recorded tab differently: press fullscreen on a video and it only fills the page, with the browser still around it. This extension never records the tab. It turns the sound up inside the page, before it reaches the speakers, so Chrome has no reason to touch fullscreen.

<p align="center"><img src="docs/popup.png" alt="The popup, in light and dark mode" width="640"></p>

## Why I built it

I wanted to boost the sound on YouTube, and every extension I tried had the same bug: after boosting, I could not get a true fullscreen anymore, only a video as big as the page. I kept having to choose between hearing the video and seeing it properly.

So I built one that does both. Then I found out it did nothing in online games, because games make their sound in a completely different way, and that became the other half of the project.

## What's in it

| Part | What it does |
| --- | --- |
| **The slider** | From 0% to 800%: small steps of 5% below 100%, for sites that are too loud, and 10% above it. The scroll wheel works anywhere in the popup. |
| **Presets** | 50%, 100%, 200%, 400% and 800%, one click each. |
| **Extra loud** | For when 800% is still not enough: brings the quiet parts up to the loud ones. Off by default. |
| **Remember volume on this site** | Off by default. When on, the site gets its volume back every time you open it. |
| **Invert scroll wheel** | For those who scroll the other way. |
| **The badge** | Shows the current volume on the icon, so you know which tab is boosted. Blue is a normal boost, orange is **Extra loud**, gray is quieter than normal. |

- **Videos and music**: anything played with `<video>` or `<audio>`, including players inside iframes and Shadow DOM.
- **Games and web apps**: sound made with Web Audio, and sounds that are never added to the page (`new Audio()`).
- **A limiter**, so loud moments are held back instead of crackling.
- **Honest percentages**: 400% is four times the signal, measured, until the limiter steps in.
- **Nothing in the way at 100%**: a page you did not boost keeps its original sound.
- **Light and dark**, following your system, and **28 languages**, following your browser.

## Install

**[Get it from the Chrome Web Store](https://chromewebstore.google.com/detail/clean-volume-booster/gnpiefpnmcjffacipldmiigmflhkjdim)**, then click the icon and move the slider. In tabs that were already open, some sites need a reload first; the popup offers it when that is the case.

Needs a browser based on Chromium 119 or newer.

### From the source

```bash
git clone https://github.com/andyhatestheworld/clean-volume-booster
```

1. Open `chrome://extensions` (`edge://extensions`, `brave://extensions` and so on also work).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick the `clean-volume-booster` folder.

## How it works

1. **Videos and music.** When you boost, every `<video>` and `<audio>` element is routed through a gain and a limiter ([`shared.js`](shared.js), [`booster.js`](booster.js)). The element itself is not changed, so the player's own volume, mute and fullscreen buttons work as before.
2. **Games.** Games connect their sound straight to the speakers. [`hook.js`](hook.js) runs before the page's scripts and puts a gain on that last connection. At 100% it lets the sound through untouched.
3. **Frames.** A player that loads later, in an iframe, asks for the tab's volume and gets it ([`background.js`](background.js)).
4. **Extra loud.** Digital sound has a fixed maximum, so past a point more volume only flattens the peaks. The ear follows the average, not the peaks. This mode compresses the sound, cuts the deepest bass, lifts the range of the voice a little and rounds off what is left at the top. Measured on a speech and a music sample already at 800%, it adds about 3 dB at a normal starting volume and 6 to 7 dB on quiet recordings.
5. **Safety first.** Some files come from another domain that does not allow their sound to be processed. Boosting those would mute them, so they are left alone and the popup tells you.

## Your data

- **Nothing leaves your browser.** There is no server, no analytics and no network request anywhere in the code.
- **Two things are stored**, in the extension's local storage: your scroll wheel preference and, only for the sites where you turn on **Remember volume on this site**, the site's name, its volume and whether **Extra loud** was on. Turning it off deletes that entry; removing the extension deletes everything.

The full text is in [PRIVACY.md](PRIVACY.md).

### Why it asks for access to all sites

| Permission | What it is for |
| --- | --- |
| Access to all sites | A tab can only be boosted from inside the page, on whatever site you choose, and games have to be caught before they start their sound. |
| `scripting` | Applies the volume you picked to the page. |
| `storage` | Keeps the two things listed above. |

## Limits

- **Mind your ears and speakers.** 800% is a lot, above all with headphones. Go up slowly. The popup reminds you at high volume.
- **Very high levels sound squashed.** The limiter keeps the sound from clipping, so past a point it gets denser rather than louder.
- **Extra loud is a trade.** Sound gets flatter, background noise comes up with everything else, and quiet recordings can jump in volume. It is made for voices and quiet videos, not for enjoying music.
- **Some players can't be boosted**: files from another domain without CORS, and protected pages such as `chrome://` and the Chrome Web Store.
- **After a refresh, a remembered site may need one click** in the page before the boost starts. It is the browser's rule for sound.
- **Boosted sound is stereo.** Surround sound is mixed down to two channels while boosting.
- **Chromium browsers only.** Firefox and Safari are not supported.

## Project structure

```text
clean-volume-booster/
+-- manifest.json        # what the extension is and what it may do
+-- popup.html           # the popup and its style
+-- popup.js             # slider, presets, wheel, saved preferences
+-- booster.js           # the sound chain: gain, limiter, Extra loud
+-- shared.js            # boosts <video> and <audio>; used by the popup and the background
+-- hook.js              # boosts Web Audio (games), runs before the page's scripts
+-- restore.js           # every new page or iframe asks for its volume
+-- background.js        # answers with the saved volume or the tab's current one
+-- _locales/            # the texts, one folder per language
+-- icon.svg             # the icon, and the PNG sizes made from it
+-- tests/
|   +-- e2e.mjs          # loads the extension in Chrome and measures the sound of the tab
|   +-- fullscreen.mjs   # checks that a boosted video covers the whole screen
+-- docs/                # images for this README
+-- PRIVACY.md
+-- LICENSE
```

## How it was tested

**By hand.** I tested it myself while building it, on YouTube, on voice messages in WhatsApp Web and in online games, going through the volume levels and the popup after each change. That is how I found that games needed a different approach, and that going past 800% makes no real difference.

**Automatically.** The tests load the extension in a real browser, play a quiet tone, and measure what the tab really puts out:

- **Loudness**: 100% leaves the sound as it was, 50% is half, 0% is silent, 400% is four times the signal, 800% never goes over the maximum, with or without **Extra loud**.
- **Kinds of sound**: `<audio>`, Web Audio, `new Audio()`, Shadow DOM, iframes added later, files from another domain with and without CORS.
- **Fullscreen**: a boosted video covers the whole screen, pixel for pixel.
- **Everyday use**: reload, back button, pages that are still loading, tabs opened before the extension was installed, mouse wheel and touchpad, pages where extensions are not allowed.

They pass on Chrome 159 and Edge 159, on Windows. To run them (Node.js 22 or newer and Chrome):

```bash
npm install --no-save playwright
node tests/e2e.mjs
node tests/fullscreen.mjs
```

The tests use a temporary profile, so yours is not touched. You may hear a faint tone.

## Contributing

Bug reports are welcome. If a site is not boosted, please send its address, your browser version and what the popup says at the bottom.

Translations are welcome too: each language is one `messages.json` in `_locales`. Most of them were not checked by a native speaker, so corrections help. There is no build step: edit the files and press reload in `chrome://extensions`.

## How it was built

Written in vanilla HTML, CSS and JavaScript, with the Web Audio API and Manifest V3.

## License

[MIT](LICENSE).
