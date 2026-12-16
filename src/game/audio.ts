// Fronteira Verde-Oliva — procedural war audio (WebAudio, zero assets).
//
// Everything is synthesized: weapon cracks/thumps per projectile kind,
// explosions scaled by radius, rain/wind loops, the nearest moving vehicle,
// radio squelch alerts and UI blips. Sounds are spatialized against the
// camera (volume + stereo pan + distance muffling + a capped speed-of-sound
// delay for heavy ordnance), voice-capped and throttled per weapon so a
// 300-soldier firefight cannot clip the output or eat FPS: noise buffers are
// generated once and reused, never allocated per shot.
//
// Autoplay policy: the AudioContext is only created/resumed inside unlock(),
// which the UI calls from real user gestures (start button, canvas click,
// key press, mute toggle). Every play* method is a no-op until then.

export type WeaponSoundKind =
  | 'bullet' // rifle / carbine
  | 'tracer_mg' // machine gun / autocannon / AA gun
  | 'sniper'
  | 'rocket' // AT rocket / RPG launch
  | 'shell' // tank cannon
  | 'mortar' // mortar / artillery launch thump
  | 'aa_missile' // MANPADS / SAM launch
  | 'fpv'; // FPV drone launch buzz

interface WeaponProfile {
  gain: number; // peak gain at point blank
  duration: number; // seconds of noise tail
  crackFreq: number; // bandpass centre of the muzzle crack when close
  bodyFreq: number; // lowpass ceiling of the body/thump when close
  audible: number; // world units beyond which the shot is not rendered
  reference: number; // distance where attenuation starts biting
  throttleMs: number; // minimum gap between two sounds of this kind
  priority: number; // 1 = rifle chatter, 5 = explosion (voice stealing order)
  thump: number; // sub-oscillator weight 0..1
  whoosh: boolean; // rocket/missile: bandpass sweeps upward instead of crack
}

const WEAPONS: Record<WeaponSoundKind, WeaponProfile> = {
  bullet: { gain: 0.15, duration: 0.11, crackFreq: 2600, bodyFreq: 900, audible: 1500, reference: 240, throttleMs: 34, priority: 1, thump: 0.15, whoosh: false },
  tracer_mg: { gain: 0.125, duration: 0.09, crackFreq: 3100, bodyFreq: 1000, audible: 1750, reference: 260, throttleMs: 26, priority: 1, thump: 0.1, whoosh: false },
  sniper: { gain: 0.3, duration: 0.42, crackFreq: 3400, bodyFreq: 650, audible: 2700, reference: 340, throttleMs: 110, priority: 3, thump: 0.45, whoosh: false },
  rocket: { gain: 0.24, duration: 0.6, crackFreq: 900, bodyFreq: 500, audible: 2200, reference: 320, throttleMs: 90, priority: 3, thump: 0.5, whoosh: true },
  shell: { gain: 0.42, duration: 0.75, crackFreq: 1500, bodyFreq: 420, audible: 3500, reference: 420, throttleMs: 80, priority: 4, thump: 0.9, whoosh: false },
  mortar: { gain: 0.2, duration: 0.32, crackFreq: 700, bodyFreq: 380, audible: 1900, reference: 300, throttleMs: 80, priority: 2, thump: 0.7, whoosh: false },
  aa_missile: { gain: 0.2, duration: 0.65, crackFreq: 1100, bodyFreq: 550, audible: 2300, reference: 320, throttleMs: 110, priority: 3, thump: 0.35, whoosh: true },
  fpv: { gain: 0.07, duration: 0.4, crackFreq: 2400, bodyFreq: 1200, audible: 900, reference: 180, throttleMs: 140, priority: 1, thump: 0, whoosh: false },
};

const MAX_VOICES = 26; // simultaneous one-shot voices (loops not counted)
const SOUND_SPEED = 9000; // world units/sec for the arrival delay (capped)
const MAX_DELAY = 0.45;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export interface EnvironmentState {
  rain: number; // 0..1 rain intensity
  paused: boolean; // paused or game over: ambience ducks
  combat: number; // live projectile count, drives distant battle rumble
  vehicle: { x: number; y: number; load: number; tracked: boolean } | null; // nearest moving vehicle
}

class TacticalAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambBus: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private whiteNoise: AudioBuffer | null = null;
  private brownNoise: AudioBuffer | null = null;

  // Ambience loop nodes (created once on unlock)
  private rainGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private vehicleGain: GainNode | null = null;
  private vehiclePan: StereoPannerNode | null = null;
  private vehicleOsc: OscillatorNode | null = null;
  private vehicleOsc2: OscillatorNode | null = null;

  private active = false; // inside a match (false on title screen)
  private voices = 0;
  private lastByKind = new Map<string, number>();
  private recentShots: number[] = []; // timestamps for chatter thinning
  private lastEnvAt = 0;
  private lastRumbleAt = 0;

  // Camera listener, fed every frame by App (plain numbers, no allocation)
  private listenerX = 0;
  private listenerY = 0;
  private listenerZoom = 0.62;
  private viewportW = 1280;

  public muted = false;
  public volume = 0.8; // 0..1 master volume (slider in the HUD)

  constructor() {
    try {
      const v = Number(localStorage.getItem('fronteira-volume'));
      if (Number.isFinite(v) && v >= 0 && v <= 1 && localStorage.getItem('fronteira-volume') !== null) {
        this.volume = v;
      }
      this.muted = localStorage.getItem('fronteira-muted') === '1';
    } catch {
      // storage unavailable (private mode): keep defaults
    }
  }

  // --- lifecycle -----------------------------------------------------------

  /** Call ONLY from a user gesture. Creates/resumes the context + graph. */
  public unlock() {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.buildGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  /** True while a match is on screen; ambience ducks to silence outside it. */
  public setActive(on: boolean) {
    this.active = on;
    if (!on && this.ctx) {
      const t = this.ctx.currentTime;
      this.rainGain?.gain.setTargetAtTime(0, t, 0.25);
      this.windGain?.gain.setTargetAtTime(0, t, 0.25);
      this.vehicleGain?.gain.setTargetAtTime(0, t, 0.15);
    }
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    try {
      localStorage.setItem('fronteira-muted', muted ? '1' : '0');
    } catch { /* ignore */ }
    this.applyMasterGain();
  }

  public setVolume(volume: number) {
    this.volume = clamp(volume, 0, 1);
    try {
      localStorage.setItem('fronteira-volume', String(this.volume));
    } catch { /* ignore */ }
    this.applyMasterGain();
  }

  private applyMasterGain() {
    if (!this.ctx || !this.master) return;
    const target = this.muted ? 0 : this.volume * this.volume; // perceptual taper
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
  }

  private buildGraph(ctx: AudioContext) {
    // Master -> compressor -> destination: many simultaneous shots squash
    // instead of clipping.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 8;
    comp.attack.value = 0.003;
    comp.release.value = 0.18;
    comp.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume * this.volume;
    this.master.connect(comp);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.9;
    this.sfxBus.connect(this.master);
    this.ambBus = ctx.createGain();
    this.ambBus.gain.value = 0.9;
    this.ambBus.connect(this.master);
    this.uiBus = ctx.createGain();
    this.uiBus.gain.value = 0.8;
    this.uiBus.connect(this.master);

    // Reused noise buffers: white for cracks/rain, brown for booms/wind.
    const whiteLen = ctx.sampleRate * 2;
    this.whiteNoise = ctx.createBuffer(1, whiteLen, ctx.sampleRate);
    const wd = this.whiteNoise.getChannelData(0);
    for (let i = 0; i < whiteLen; i++) wd[i] = Math.random() * 2 - 1;

    const brownLen = ctx.sampleRate * 3;
    this.brownNoise = ctx.createBuffer(1, brownLen, ctx.sampleRate);
    const bd = this.brownNoise.getChannelData(0);
    let last = 0;
    let peak = 0;
    for (let i = 0; i < brownLen; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      bd[i] = last * 3.5;
      peak = Math.max(peak, Math.abs(bd[i]));
    }
    if (peak > 0) for (let i = 0; i < brownLen; i++) bd[i] /= peak;

    this.buildAmbienceLoops(ctx);
  }

  private loopSource(ctx: AudioContext, buffer: AudioBuffer): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    // Random offset so layered loops never phase-lock.
    src.start(0, Math.random() * buffer.duration);
    return src;
  }

  private buildAmbienceLoops(ctx: AudioContext) {
    if (!this.whiteNoise || !this.brownNoise || !this.ambBus || !this.sfxBus) return;

    // Rain: white noise through a bandpass hiss + lowpass body.
    const rainSrc = this.loopSource(ctx, this.whiteNoise);
    const rainBand = ctx.createBiquadFilter();
    rainBand.type = 'bandpass';
    rainBand.frequency.value = 1600;
    rainBand.Q.value = 0.45;
    const rainLow = ctx.createBiquadFilter();
    rainLow.type = 'lowpass';
    rainLow.frequency.value = 5200;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSrc.connect(rainBand);
    rainBand.connect(rainLow);
    rainLow.connect(this.rainGain);
    this.rainGain.connect(this.ambBus);

    // Wind / open-field air: brown noise, slow LFO breathing on the filter.
    const windSrc = this.loopSource(ctx, this.brownNoise);
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 340;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 130;
    lfo.connect(lfoGain);
    lfoGain.connect(windFilter.frequency);
    lfo.start();
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(this.ambBus);

    // Vehicle engine: two detuned saws (fundamental + fifth-ish growl)
    // through a lowpass, plus a little track/tyre noise. Gain/pan/pitch are
    // driven by updateEnvironment from the nearest moving vehicle.
    this.vehicleOsc = ctx.createOscillator();
    this.vehicleOsc.type = 'sawtooth';
    this.vehicleOsc.frequency.value = 52;
    this.vehicleOsc2 = ctx.createOscillator();
    this.vehicleOsc2.type = 'square';
    this.vehicleOsc2.frequency.value = 78;
    const vehFilter = ctx.createBiquadFilter();
    vehFilter.type = 'lowpass';
    vehFilter.frequency.value = 420;
    const vehNoise = this.loopSource(ctx, this.brownNoise);
    const vehNoiseFilter = ctx.createBiquadFilter();
    vehNoiseFilter.type = 'bandpass';
    vehNoiseFilter.frequency.value = 300;
    vehNoiseFilter.Q.value = 0.7;
    const vehNoiseGain = ctx.createGain();
    vehNoiseGain.gain.value = 0.5;
    this.vehicleGain = ctx.createGain();
    this.vehicleGain.gain.value = 0;
    this.vehiclePan = ctx.createStereoPanner();
    this.vehicleOsc.connect(vehFilter);
    this.vehicleOsc2.connect(vehFilter);
    vehFilter.connect(this.vehicleGain);
    vehNoise.connect(vehNoiseFilter);
    vehNoiseFilter.connect(vehNoiseGain);
    vehNoiseGain.connect(this.vehicleGain);
    this.vehicleGain.connect(this.vehiclePan);
    this.vehiclePan.connect(this.sfxBus);
    this.vehicleOsc.start();
    this.vehicleOsc2.start();
  }

  // --- listener / environment ----------------------------------------------

  public setListener(x: number, y: number, zoom: number, viewportW: number) {
    this.listenerX = x;
    this.listenerY = y;
    this.listenerZoom = zoom;
    this.viewportW = viewportW;
  }

  /** Rain/wind/vehicle loops + distant battle rumble. Internally throttled. */
  public updateEnvironment(env: EnvironmentState) {
    const ctx = this.ready();
    if (!ctx || !this.active) return;
    const nowMs = performance.now();
    if (nowMs - this.lastEnvAt < 140) return;
    this.lastEnvAt = nowMs;
    const t = ctx.currentTime;
    const duck = env.paused ? 0.22 : 1;

    const rain = clamp(env.rain, 0, 1);
    this.rainGain?.gain.setTargetAtTime(0.16 * Math.pow(rain, 1.25) * duck, t, 0.6);
    this.windGain?.gain.setTargetAtTime((0.012 + 0.03 * rain) * duck, t, 0.8);

    if (this.vehicleGain && this.vehiclePan && this.vehicleOsc && this.vehicleOsc2) {
      if (env.vehicle && !env.paused) {
        const s = this.spatial(env.vehicle.x, env.vehicle.y, 1150, 230);
        const load = clamp(env.vehicle.load, 0, 1);
        const gain = (env.vehicle.tracked ? 0.17 : 0.12) * s.attenuation * (0.35 + 0.65 * load);
        this.vehicleGain.gain.setTargetAtTime(gain, t, 0.18);
        this.vehiclePan.pan.setTargetAtTime(s.pan, t, 0.18);
        const base = (env.vehicle.tracked ? 44 : 56) + 34 * load;
        this.vehicleOsc.frequency.setTargetAtTime(base, t, 0.25);
        this.vehicleOsc2.frequency.setTargetAtTime(base * 1.5, t, 0.25);
      } else {
        this.vehicleGain.gain.setTargetAtTime(0, t, 0.2);
      }
    }

    // Distant front-line rumble while a real firefight is running somewhere
    // on the map: soft, muffled, randomly panned thumps under everything.
    if (!env.paused && env.combat >= 8 && nowMs - this.lastRumbleAt > 1600 && Math.random() < 0.55) {
      this.lastRumbleAt = nowMs;
      this.distantRumble(ctx, Math.min(1, env.combat / 40));
    }
  }

  private distantRumble(ctx: AudioContext, intensity: number) {
    if (!this.brownNoise || !this.ambBus || !this.claimVoice(2)) return;
    const t = ctx.currentTime + Math.random() * 0.25;
    const src = ctx.createBufferSource();
    src.buffer = this.brownNoise;
    src.playbackRate.value = 0.55 + Math.random() * 0.3;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 150 + Math.random() * 90;
    const gain = ctx.createGain();
    const peak = 0.05 + 0.07 * intensity;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.09);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.random() * 1.4 - 0.7;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(this.ambBus);
    src.start(t, Math.random() * 1.5);
    src.stop(t + 1);
    src.onended = () => this.releaseVoice();
  }

  // --- spatial helpers -------------------------------------------------------

  private ready(): AudioContext | null {
    if (!this.ctx || this.ctx.state !== 'running' || this.muted) return null;
    return this.ctx;
  }

  private spatial(x: number, y: number, audible: number, reference: number) {
    const dx = x - this.listenerX;
    const dy = y - this.listenerY;
    const dist = Math.hypot(dx, dy);
    const attenuation = dist >= audible ? 0 : 1 / (1 + Math.pow(dist / reference, 1.65));
    // Pan by where the source sits inside the visible width, so zooming out
    // naturally narrows the stereo field of a given fight.
    const halfViewW = Math.max(240, this.viewportW / (2 * Math.max(0.1, this.listenerZoom)));
    const pan = clamp(dx / halfViewW, -1, 1) * 0.85;
    // 0 = point blank (full crack), 1 = at the edge of hearing (pure rumble)
    const muffle = clamp(dist / audible, 0, 1);
    return { dist, attenuation, pan, muffle };
  }

  private claimVoice(priority: number): boolean {
    if (this.voices >= MAX_VOICES && priority < 3) return false;
    if (this.voices >= MAX_VOICES + 8) return false;
    this.voices++;
    return true;
  }

  private releaseVoice() {
    this.voices = Math.max(0, this.voices - 1);
  }

  private throttled(kind: string, throttleMs: number): boolean {
    const now = performance.now();
    const last = this.lastByKind.get(kind) ?? -Infinity;
    if (now - last < throttleMs) return true;
    this.lastByKind.set(kind, now);
    return false;
  }

  // --- weapons & explosions --------------------------------------------------

  /** One shot/launch of the given kind at a world position. */
  public playWeapon(kind: WeaponSoundKind, x: number, y: number) {
    const ctx = this.ready();
    if (!ctx || !this.sfxBus || !this.whiteNoise || !this.brownNoise) return;
    const p = WEAPONS[kind];
    const s = this.spatial(x, y, p.audible, p.reference);
    if (s.attenuation <= 0.004) return;
    if (this.throttled(kind, p.throttleMs)) return;

    // Chatter thinning: in a mass firefight, rifle/MG shots beyond ~16 in a
    // quarter second are dropped probabilistically — the ear hears a wall of
    // fire either way, and the voice cap stays free for heavy weapons.
    if (p.priority <= 1) {
      const now = performance.now();
      this.recentShots = this.recentShots.filter((ts) => now - ts < 250);
      if (this.recentShots.length > 16 && Math.random() < 0.65) return;
      this.recentShots.push(now);
    }
    if (!this.claimVoice(p.priority)) return;

    const delay = p.priority >= 3 ? Math.min(MAX_DELAY, s.dist / SOUND_SPEED) : Math.min(0.12, s.dist / SOUND_SPEED);
    const t = ctx.currentTime + delay;
    const peak = p.gain * s.attenuation * (0.9 + Math.random() * 0.2);
    const dur = p.duration * (1 + s.muffle * 0.7); // distant shots smear longer

    const out = ctx.createGain();
    out.gain.value = 1;
    const pan = ctx.createStereoPanner();
    pan.pan.value = s.pan;
    out.connect(pan);
    pan.connect(this.sfxBus);

    // Crack / whoosh layer (white noise)
    const crack = ctx.createBufferSource();
    crack.buffer = this.whiteNoise;
    crack.playbackRate.value = 0.92 + Math.random() * 0.16;
    const crackFilter = ctx.createBiquadFilter();
    if (p.whoosh) {
      crackFilter.type = 'bandpass';
      crackFilter.Q.value = 1.1;
      crackFilter.frequency.setValueAtTime(lerp(420, 200, s.muffle), t);
      crackFilter.frequency.exponentialRampToValueAtTime(lerp(1900, 520, s.muffle), t + dur * 0.75);
    } else {
      crackFilter.type = 'bandpass';
      crackFilter.Q.value = 0.8;
      crackFilter.frequency.value = lerp(p.crackFreq, 480, Math.pow(s.muffle, 0.75));
    }
    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(peak, t);
    crackGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(out);
    crack.start(t, Math.random() * 1.2);
    crack.stop(t + dur + 0.02);

    // Body layer (brown noise through a distance-muffled lowpass)
    const body = ctx.createBufferSource();
    body.buffer = this.brownNoise;
    body.playbackRate.value = 0.85 + Math.random() * 0.3;
    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(lerp(p.bodyFreq * 2.2, 190, s.muffle), t);
    bodyFilter.frequency.exponentialRampToValueAtTime(lerp(p.bodyFreq * 0.55, 110, s.muffle), t + dur);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(peak * 0.85, t);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + dur * 1.15);
    body.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(out);
    body.start(t, Math.random() * 1.8);
    body.stop(t + dur * 1.15 + 0.02);
    body.onended = () => this.releaseVoice();

    // Chest thump for heavy weapons when reasonably close
    if (p.thump > 0 && s.muffle < 0.75) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(kind === 'mortar' ? 96 : 78, t);
      osc.frequency.exponentialRampToValueAtTime(38, t + Math.min(0.32, dur));
      const oscGain = ctx.createGain();
      oscGain.gain.setValueAtTime(peak * p.thump * (1 - s.muffle), t);
      oscGain.gain.exponentialRampToValueAtTime(0.0001, t + Math.min(0.36, dur * 1.1));
      osc.connect(oscGain);
      oscGain.connect(out);
      osc.start(t);
      osc.stop(t + 0.4);
    }

    // FPV launch: little electric buzz climbing away
    if (kind === 'fpv') {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(165, t);
      osc.frequency.exponentialRampToValueAtTime(330, t + dur);
      const oscFilter = ctx.createBiquadFilter();
      oscFilter.type = 'bandpass';
      oscFilter.frequency.value = 900;
      oscFilter.Q.value = 2.2;
      const oscGain = ctx.createGain();
      oscGain.gain.setValueAtTime(peak * 0.7, t);
      oscGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(oscFilter);
      oscFilter.connect(oscGain);
      oscGain.connect(out);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  /** Explosion at a world position; radius is the visual blast radius. */
  public playExplosion(x: number, y: number, radius: number) {
    const ctx = this.ready();
    if (!ctx || !this.sfxBus || !this.whiteNoise || !this.brownNoise) return;
    const size = clamp(radius / 48, 0.3, 1.7);
    const audible = 1500 + 1500 * size;
    const s = this.spatial(x, y, audible, 430);
    if (s.attenuation <= 0.004) return;
    if (this.throttled('explosion', radius < 16 ? 70 : 50)) return;
    if (!this.claimVoice(5)) return;

    const t = ctx.currentTime + Math.min(MAX_DELAY, s.dist / SOUND_SPEED);
    const peak = 0.52 * size * s.attenuation;
    const dur = 0.5 + 0.55 * size + s.muffle * 0.35;

    const pan = ctx.createStereoPanner();
    pan.pan.value = s.pan;
    pan.connect(this.sfxBus);

    // Main boom (brown noise, lowpass collapsing to sub rumble)
    const boom = ctx.createBufferSource();
    boom.buffer = this.brownNoise;
    boom.playbackRate.value = 0.7 + Math.random() * 0.25;
    const boomFilter = ctx.createBiquadFilter();
    boomFilter.type = 'lowpass';
    boomFilter.frequency.setValueAtTime(lerp(1050, 240, s.muffle), t);
    boomFilter.frequency.exponentialRampToValueAtTime(58, t + dur);
    const boomGain = ctx.createGain();
    boomGain.gain.setValueAtTime(0.0001, t);
    boomGain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.012);
    boomGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    boom.connect(boomFilter);
    boomFilter.connect(boomGain);
    boomGain.connect(pan);
    boom.start(t, Math.random() * 1.4);
    boom.stop(t + dur + 0.02);
    boom.onended = () => this.releaseVoice();

    // Initial crack/debris snap (only reads when not too far)
    if (s.muffle < 0.8) {
      const crack = ctx.createBufferSource();
      crack.buffer = this.whiteNoise;
      const crackFilter = ctx.createBiquadFilter();
      crackFilter.type = 'highpass';
      crackFilter.frequency.value = lerp(1400, 500, s.muffle);
      const crackGain = ctx.createGain();
      crackGain.gain.setValueAtTime(peak * 0.55 * (1 - s.muffle), t);
      crackGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16 + 0.1 * size);
      crack.connect(crackFilter);
      crackFilter.connect(crackGain);
      crackGain.connect(pan);
      crack.start(t, Math.random() * 1.2);
      crack.stop(t + 0.3);
    }

    // Sub thump
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(62, t);
    osc.frequency.exponentialRampToValueAtTime(30, t + dur * 0.8);
    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(peak * 0.65, t);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.85);
    osc.connect(oscGain);
    oscGain.connect(pan);
    osc.start(t);
    osc.stop(t + dur);
  }

  // --- radio & UI --------------------------------------------------------------

  /** Radio squelch + two-tone beep. Urgent = higher, faster, louder. */
  public playAlert(urgent = false) {
    const ctx = this.ready();
    if (!ctx || !this.uiBus || !this.whiteNoise) return;
    if (this.throttled('alert', urgent ? 650 : 1100)) return;
    if (!this.claimVoice(4)) return;
    const t = ctx.currentTime;

    // Squelch burst
    const squelch = ctx.createBufferSource();
    squelch.buffer = this.whiteNoise;
    const squelchFilter = ctx.createBiquadFilter();
    squelchFilter.type = 'bandpass';
    squelchFilter.frequency.value = 2100;
    squelchFilter.Q.value = 0.9;
    const squelchGain = ctx.createGain();
    squelchGain.gain.setValueAtTime(0.045, t);
    squelchGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
    squelch.connect(squelchFilter);
    squelchFilter.connect(squelchGain);
    squelchGain.connect(this.uiBus);
    squelch.start(t, Math.random());
    squelch.stop(t + 0.06);

    const base = urgent ? 1046 : 880;
    const step = urgent ? 0.085 : 0.11;
    [base, base * 1.335].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      const start = t + 0.045 + i * step;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(urgent ? 0.075 : 0.055, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + step + 0.05);
      osc.connect(gain);
      gain.connect(this.uiBus as GainNode);
      osc.start(start);
      osc.stop(start + step + 0.06);
      if (i === 1) osc.onended = () => this.releaseVoice();
    });
  }

  private uiTone(from: number, to: number, dur: number, gainPeak: number, type: OscillatorType, kind: string) {
    const ctx = this.ready();
    if (!ctx || !this.uiBus) return;
    if (this.throttled(kind, 55)) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, to), t + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(this.uiBus);
    osc.start(t);
    osc.stop(t + dur + 0.01);
  }

  public playClick() {
    this.uiTone(520, 280, 0.05, 0.055, 'triangle', 'click');
  }

  public playOrder() {
    // Short radio confirm: two rising blips
    const ctx = this.ready();
    if (!ctx || !this.uiBus) return;
    if (this.throttled('order', 70)) return;
    const t = ctx.currentTime;
    [640, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      const start = t + i * 0.045;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.05, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.09);
      osc.connect(gain);
      gain.connect(this.uiBus as GainNode);
      osc.start(start);
      osc.stop(start + 0.1);
    });
  }

  public playError() {
    this.uiTone(190, 132, 0.15, 0.05, 'sawtooth', 'error');
  }
}

export const tacticalAudio = new TacticalAudio();
