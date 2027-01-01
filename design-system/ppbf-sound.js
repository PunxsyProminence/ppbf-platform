/* ===========================================================================
   PPBF Sound — the gym's own noises, synthesized
   ---------------------------------------------------------------------------
   ZERO ASSETS, same as everything else. There are no .mp3 or .wav files here:
   every sound is built from oscillators and filtered noise through the Web
   Audio API. The kiosk renders on a cold tablet with no network, and every
   voice still works there.

   ONE OPT-IN RECORDING (Jason 2026-10-21, "A: Free boxing-bell recording"):
   a page may hand the engine a recording to ring in place of a voice
   (setRecording). The gym TV does, for a real boxing-ring bell. Nothing is
   fetched unless a page asks, and the synthesized voice stays the fallback:
   until the file has loaded, or if it is missing, offline or undecodable,
   play() synthesizes exactly as before.

   FIVE RULES, stricter than the visual system's:

   1. OFF ON ANYONE'S OWN DEVICE until they ask. The gym's own screens, its TV
      and its marked tablets, start with sound on (Jason 2026-12-26: sound on
      for the gym TV and the coach tablet, phones quiet unless switched on).
      Most browsers want a press before audio can start; some TVs do not.

   2. NEVER THE ONLY CHANNEL. Law 3 does not stop applying because the channel
      is audio. Every sound accompanies a visible change — a stamp, a badge, a
      state flip. A user with the volume down, on a loud gym floor, or with a
      hearing impairment loses nothing. Sound is confirmation, never
      information.

   3. STATE CHANGES ONLY. A check-in accepted, a lock engaged, a round bell.
      Never hover, never focus, never keystrokes. UI chrome that clicks is how
      a tool starts feeling like a toy, and this one holds medical clearances.

   4. THE FLOOR IS LOUD. A gym floor at session time can drown a tablet
      speaker, so the visual channel always carries the whole message there too.

   5. ONE AT A TIME, AND SHORT. Nothing here runs past ~1.2s, and an overlapping
      call is dropped rather than stacked. A queue of chimes is noise. A
      recording runs its own length (a ring bell's ding-ding-ding is a few
      seconds) and holds the engine busy for all of it, so it never stacks.

   A CLASSIC SCRIPT, DELIBERATELY. This is not an ES module, because browsers
   block `import` over file:// on CORS grounds and every other preview in this
   folder opens by double-clicking it off disk. A module here would mean the
   sound section silently vanished for anyone browsing the design system the
   normal way. So the file defines one global and nothing else.

   USAGE — preview pages, and anything served from disk:
     <script src="../ppbf-sound.js"></script>
     const snd = new PPBFSound();
     await snd.enable();          // must be inside a click/keydown handler
     snd.play('bell');
     await snd.setEnabled(false); // persisted to localStorage

   USAGE — the Next.js app (bundlers happily take the side effect):
     import '@/../../design-system/ppbf-sound.js';
     const snd = new window.PPBFSound();

   Voices: 'bell' 'stamp' 'latch' 'accept' 'refuse' 'knock' 'chalk' 'card'
   ========================================================================= */
(function () {
'use strict';

const STORAGE_KEY = 'ppbf.sound.enabled';

/* Bell partials are inharmonic — that is what separates struck bronze from a
   sine beep. These ratios approximate a small boxing-ring gong. */
const BELL_PARTIALS = [
  { ratio: 1.00, gain: 0.50, decay: 1.15 },
  { ratio: 2.01, gain: 0.22, decay: 0.80 },
  { ratio: 3.04, gain: 0.13, decay: 0.55 },
  { ratio: 4.22, gain: 0.07, decay: 0.35 },
  { ratio: 5.78, gain: 0.04, decay: 0.22 },
];

class PPBFSound {
  #ctx = null;
  #master = null;
  #enabled = false;
  #busyUntil = 0;
  /** voice -> the recording asked for; URL -> its decoded audio once loaded; URLs fetched (once each). */
  #recordingUrls = new Map();
  #audio = new Map();
  #fetched = new Set();

  constructor({ volume = 0.35 } = {}) {
    this.volume = volume;
    // Restore the stored choice, but never construct an AudioContext here:
    // one created outside a user gesture starts suspended and some browsers
    // warn on every page load.
    this.#enabled = readStoredPreference();
  }

  get enabled() { return this.#enabled; }

  /** True once audio is actually live and play() can make noise. */
  get running() { return this.#enabled && this.#ctx?.state === 'running'; }

  #open() {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio unavailable');
    if (!this.#ctx) {
      this.#ctx = new Ctor();
      this.#master = this.#ctx.createGain();
      this.#master.connect(this.#ctx.destination);
    }
  }

  #start() {
    this.#master.gain.value = this.volume;
    for (const url of this.#recordingUrls.values()) this.#loadRecording(url);
    this.#enabled = true;
  }

  /**
   * Turn sound on. MUST be called from inside a user gesture.
   * Resolves true if audio is live afterwards. remember: false leaves the
   * stored choice as it is: nobody asked, the screen is one of the gym's own.
   */
  async enable({ remember = true } = {}) {
    try {
      this.#open();
      // Not only 'suspended': an iPad that was locked comes back 'interrupted'.
      if (this.#ctx.state !== 'running') await this.#ctx.resume();
      this.#start();
      if (remember) writeStoredPreference(true);
      return this.#ctx.state === 'running';
    } catch {
      // No Web Audio (old browser, locked-down kiosk). Stay silent — rule 2
      // means the visual channel already carries the whole message.
      this.#enabled = false;
      return false;
    }
  }

  /**
   * Sound with no press, where this browser allows it (a TV's may). Elsewhere
   * false within a second, and the next press starts it. Stores nothing.
   */
  async enableUnpressed() {
    try {
      this.#open();
      // A browser that wants a press leaves this promise waiting for one, so it is not waited for.
      if (this.#ctx.state !== 'running') Promise.resolve(this.#ctx.resume()).catch(() => {});
      for (let i = 0; i < 10 && this.#ctx.state !== 'running'; i++) {
        await new Promise((done) => setTimeout(done, 100));
      }
      if (this.#ctx.state !== 'running') return false;
      this.#start();
      return true;
    } catch {
      return false;
    }
  }

  /** @param {boolean} on */
  async setEnabled(on, { remember = true } = {}) {
    if (on) return this.enable({ remember });
    this.#enabled = false;
    if (remember) writeStoredPreference(false);
    if (this.#master) this.#master.gain.value = 0;
    return false;
  }

  /**
   * Ring a recording in place of a voice; null goes back to the synthesized
   * one. Safe before enable(): the file is fetched once audio is live, and
   * each URL only once.
   */
  setRecording(name, url) {
    if (!url) {
      this.#recordingUrls.delete(name);
      return;
    }
    this.#recordingUrls.set(name, url);
    if (this.#ctx) this.#loadRecording(url);
  }

  /**
   * Fetches and decodes a recording. Never throws. A missing or undecodable
   * file is not asked for again on this page; a fetch that failed outright
   * (the TV was offline) is tried again the next time that voice plays.
   */
  async #loadRecording(url) {
    if (this.#fetched.has(url)) return;
    this.#fetched.add(url);
    let response;
    try {
      response = await fetch(url);
    } catch {
      this.#fetched.delete(url);
      return;
    }
    try {
      if (!response.ok) return;
      this.#audio.set(url, await this.#ctx.decodeAudioData(await response.arrayBuffer()));
    } catch {
      // A format this browser cannot decode: the synthesized voice rings.
    }
  }

  /**
   * Fire a voice by name. Safe to call unconditionally: returns false and does
   * nothing when disabled, unsupported, unknown, or still busy.
   * @returns {boolean} whether the sound was actually started
   */
  play(name) {
    if (!this.running) return false;
    const now = this.#ctx.currentTime;
    if (now < this.#busyUntil) return false;      // rule 5: no stacking

    const url = this.#recordingUrls.get(name);
    const recording = url && this.#audio.get(url);
    if (url && !recording) this.#loadRecording(url);   // for next time; no-op once asked
    if (recording) {
      this.#busyUntil = now + this.#recorded(recording);
      return true;
    }

    switch (name) {
      case 'bell':   this.#busyUntil = now + this.#bell();   return true;
      case 'stamp':  this.#busyUntil = now + this.#stamp();  return true;
      case 'latch':  this.#busyUntil = now + this.#latch();  return true;
      case 'accept': this.#busyUntil = now + this.#accept(); return true;
      case 'refuse': this.#busyUntil = now + this.#refuse(); return true;
      case 'knock':  this.#busyUntil = now + this.#knock();  return true;
      case 'chalk':  this.#busyUntil = now + this.#chalk();  return true;
      case 'card':   this.#busyUntil = now + this.#card();   return true;
      default: return false;
    }
  }

  /* --- primitives ------------------------------------------------------- */

  /** Percussive envelope: near-instant attack, exponential decay. */
  #env(dur, peak, delay = 0) {
    const g = this.#ctx.createGain();
    const t = this.#ctx.currentTime + delay;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + 0.004);
    // exponentialRampToValueAtTime can never reach 0, so decay to a floor.
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(this.#master);
    return g;
  }

  #tone({ freq, dur, type = 'sine', peak = 0.4, delay = 0 }) {
    const t = this.#ctx.currentTime + delay;
    const o = this.#ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    const g = this.#env(dur, peak, delay);
    o.connect(g);
    o.start(t);
    o.stop(t + dur + 0.02);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  /* A burst of filtered noise — the transient of a physical impact. Without
     it a "thud" is just a low sine, which reads as a video game. */
  #noise({ dur, cutoff = 1400, to = null, type = 'lowpass', peak = 0.5, q = 0.8, delay = 0 }) {
    const t = this.#ctx.currentTime + delay;
    const rate = this.#ctx.sampleRate;
    const len = Math.max(1, Math.ceil(rate * dur));
    const buf = this.#ctx.createBuffer(1, len, rate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    const src = this.#ctx.createBufferSource();
    src.buffer = buf;
    const filt = this.#ctx.createBiquadFilter();
    filt.type = type;
    filt.frequency.setValueAtTime(cutoff, t);
    if (to) filt.frequency.exponentialRampToValueAtTime(to, t + dur);   // a stroke, not a hit
    filt.Q.value = q;
    const g = this.#env(dur, peak, delay);
    src.connect(filt);
    filt.connect(g);
    src.start(t);
    src.onended = () => { src.disconnect(); filt.disconnect(); g.disconnect(); };
  }

  /** A recording, played once through the master level. Returns its length. */
  #recorded(audio) {
    const src = this.#ctx.createBufferSource();
    src.buffer = audio;
    src.connect(this.#master);
    src.start(this.#ctx.currentTime);
    src.onended = () => { src.disconnect(); };
    return audio.duration;
  }

  /* --- the eight voices. Each returns its duration in seconds. ------------ */

  /** The round bell. Struck bronze: inharmonic partials, long tail. */
  #bell() {
    for (const p of BELL_PARTIALS) {
      this.#tone({ freq: 784 * p.ratio, dur: p.decay, type: 'sine', peak: p.gain });
    }
    // The strike. Without a transient the bell fades in rather than being hit.
    this.#noise({ dur: 0.03, cutoff: 5200, type: 'bandpass', peak: 0.30, q: 1.4 });
    return 1.15;
  }

  /** A rubber stamp driven into paper. Impact, no ring — same physics as
      --e-stamp: it arrives and stops dead. */
  #stamp() {
    this.#noise({ dur: 0.07, cutoff: 900, type: 'lowpass', peak: 0.85 });
    this.#tone({ freq: 128, dur: 0.10, type: 'triangle', peak: 0.55 });
    return 0.14;
  }

  /** A lock engaging — Layer 11. Mechanical and final, deliberately not a
      "sad" tone: a safety lock is correct behaviour, not a failure. */
  #latch() {
    this.#noise({ dur: 0.045, cutoff: 2600, type: 'bandpass', peak: 0.70, q: 2.2 });
    this.#tone({ freq: 196, dur: 0.16, type: 'square', peak: 0.16 });
    this.#tone({ freq: 392, dur: 0.09, type: 'triangle', peak: 0.14 });
    return 0.20;
  }

  /** Accepted — a check-in cleared. Two notes rising a fifth. */
  #accept() {
    this.#tone({ freq: 523.25, dur: 0.13, type: 'triangle', peak: 0.42 });
    this.#tone({ freq: 783.99, dur: 0.20, type: 'triangle', peak: 0.38, delay: 0.09 });
    return 0.32;
  }

  /** Refused — Layer 20 declines, or a gate withholds. A flat low double note,
      firm rather than shrill: the REDACTED stamp on screen does the telling. */
  #refuse() {
    this.#tone({ freq: 174.61, dur: 0.22, type: 'sawtooth', peak: 0.22 });
    this.#tone({ freq: 164.81, dur: 0.28, type: 'sawtooth', peak: 0.18, delay: 0.02 });
    return 0.30;
  }

  /** The ten-second knock -- the gym's wooden clapper before the round bell
      (WO-N1-04). Two dry hits of hardwood, no pitch to speak of and no ring,
      so it can never be mistaken for the bell itself. */
  #knock() {
    for (const delay of [0, 0.16]) {
      this.#noise({ dur: 0.05, cutoff: 1800, type: 'bandpass', peak: 0.80, q: 3.0, delay });
      this.#tone({ freq: 340, dur: 0.06, type: 'triangle', peak: 0.30, delay });
    }
    return 0.26;
  }

  /** A mark in chalk: the short stroke, then the long one. */
  #chalk() {
    this.#noise({ dur: 0.07, cutoff: 3400, type: 'bandpass', peak: 1.00, q: 1.6 });
    this.#noise({ dur: 0.13, cutoff: 4300, to: 5600, type: 'bandpass', peak: 1.20, q: 1.8, delay: 0.085 });
    this.#tone({ freq: 2350, dur: 0.02, type: 'triangle', peak: 0.12 });
    return 0.22;
  }

  /** A card turned over and laid down. */
  #card() {
    this.#noise({ dur: 0.16, cutoff: 1500, to: 5200, type: 'bandpass', peak: 0.80, q: 0.7 });
    this.#noise({ dur: 0.05, cutoff: 700, type: 'lowpass', peak: 1.40, delay: 0.20 });
    return 0.26;
  }
}

/* --- preference storage --------------------------------------------------
   localStorage throws in some embedded webviews and in private mode. A sound
   preference is never worth breaking a page over. */
function readStoredPreference() {
  try { return globalThis.localStorage?.getItem(STORAGE_KEY) === '1'; }
  catch { return false; }
}
function writeStoredPreference(on) {
  try { globalThis.localStorage?.setItem(STORAGE_KEY, on ? '1' : '0'); }
  catch { /* a blocked storage API is not an error worth surfacing */ }
}

globalThis.PPBFSound = PPBFSound;
})();
