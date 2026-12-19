import * as Tone from 'tone'
import type { Judgment, Side } from '../game/types.ts'

/**
 * Hit sounds: synthesized drum kits built with Tone.js (MIT-licensed,
 * https://tonejs.github.io). There are no samples to download.
 *
 * Each kit is a small drum set. The drum you hit depends on where the beat
 * falls in the bar (kick / low drum on the downbeat, other drums on 2–4,
 * hi-hat on off-beats), and the left and right hands play different drums. A
 * cymbal crashes only now and then: on the downbeat that opens a 4-bar phrase
 * and on double saucers. A SLAP adds a splash. A song uses one kit per
 * section (≤ 4 sections), so the kit changes at most 3 times.
 */

type Drum = (time: number, vel: number) => void

interface Kit {
  name: string
  /** per hand: [downbeat, beat 3, beats 2 & 4] */
  L: [Drum, Drum, Drum]
  R: [Drum, Drum, Drum]
  /** off-beats, per hand */
  hat: Record<Side, Drum>
  cymbal: Drum
}

const WEIGHT: Record<Exclude<Judgment, 'miss'>, number> = { perfect: 1, great: 0.8, good: 0.6 }

/**
 * Tone's synths are monophonic and throw when re-triggered before their last
 * note ends, so each drum is a small round-robin pool.
 */
function pool<T>(make: () => T, n = 3): () => T {
  const xs = Array.from({ length: n }, make)
  let i = 0
  return () => xs[i++ % n]
}

/** drum building blocks, all routed into one output node */
function builders(out: Tone.ToneAudioNode) {
  const level = (g: number) => new Tone.Gain(g).connect(out)

  /** kicks, toms, congas, bongos: a pitched membrane with a falling pitch */
  const membrane = (note: Tone.Unit.Frequency, o: { pitchDecay: number; octaves: number; decay: number; level?: number }): Drum => {
    const dest = level(o.level ?? 1)
    const get = pool(() =>
      new Tone.MembraneSynth({
        pitchDecay: o.pitchDecay,
        octaves: o.octaves,
        oscillator: { type: 'sine' },
        envelope: { attack: 0.001, decay: o.decay, sustain: 0, release: 0.05 },
      }).connect(dest),
    )
    return (t, v) => get().triggerAttackRelease(note, o.decay, t, v)
  }

  /** filtered noise burst; `pulses` > 1 makes a hand clap */
  const noise = (o: { type: 'white' | 'pink'; filter: Tone.FilterOptions['type']; freq: number; q?: number; decay: number; level: number; pulses?: number }): Drum => {
    const dest = new Tone.Filter({ type: o.filter, frequency: o.freq, Q: o.q ?? 1 }).connect(level(o.level))
    const pulses = o.pulses ?? 1
    const get = pool(() => new Tone.NoiseSynth({ noise: { type: o.type }, envelope: { attack: 0.001, decay: o.decay, sustain: 0 } }).connect(dest), 3 * pulses)
    return (t, v) => {
      for (let k = 0; k < pulses; k++) {
        const last = k === pulses - 1
        get().triggerAttackRelease(last ? o.decay : 0.008, t + k * 0.011, last ? v : v * 0.7)
      }
    }
  }

  /** hats, cymbals, cowbell: inharmonic FM partials */
  const metal = (freq: number, o: { harmonicity: number; modulationIndex: number; resonance: number; octaves: number; decay: number; level: number }, n = 3): Drum => {
    const dest = level(o.level)
    const get = pool(
      () =>
        new Tone.MetalSynth({
          harmonicity: o.harmonicity,
          modulationIndex: o.modulationIndex,
          resonance: o.resonance,
          octaves: o.octaves,
          envelope: { attack: 0.001, decay: o.decay, release: 0.05 },
        }).connect(dest),
      n,
    )
    return (t, v) => get().triggerAttackRelease(freq, o.decay, t, v)
  }

  /** woody FM hits: rim shots, claves, electro toms */
  const fm = (note: Tone.Unit.Frequency, o: { harmonicity: number; modulationIndex: number; decay: number; level: number }): Drum => {
    // FM voices come out ~6x quieter than membranes at the same gain
    const dest = level(o.level * 6)
    const get = pool(() =>
      new Tone.FMSynth({
        harmonicity: o.harmonicity,
        modulationIndex: o.modulationIndex,
        envelope: { attack: 0.001, decay: o.decay, sustain: 0, release: 0.03 },
        modulationEnvelope: { attack: 0.001, decay: o.decay * 0.4, sustain: 0, release: 0.02 },
      }).connect(dest),
    )
    return (t, v) => get().triggerAttackRelease(note, o.decay, t, v)
  }

  const both = (...ds: Drum[]): Drum => (t, v) => ds.forEach((d) => d(t, v))

  // shared cymbal recipes
  const crash = (bright: number): Drum =>
    both(
      metal(300 * bright, { harmonicity: 5.1, modulationIndex: 64, resonance: 4200 * bright, octaves: 1.5, decay: 1.4, level: 0.32 }, 2),
      noise({ type: 'white', filter: 'highpass', freq: 6500, decay: 1.1, level: 0.25 }),
    )
  const hat = (freq: number, decay: number, level = 0.8) =>
    metal(freq, { harmonicity: 5.1, modulationIndex: 32, resonance: 7500, octaves: 1.5, decay, level })

  return { membrane, noise, metal, fm, both, crash, hat }
}

type B = ReturnType<typeof builders>

const KITS: { name: string; make: (b: B) => Omit<Kit, 'name'> }[] = [
  {
    name: 'ROCK',
    make: ({ membrane, noise, fm, both, crash, hat }) => ({
      L: [
        membrane('C1', { pitchDecay: 0.05, octaves: 7, decay: 0.4 }), // kick
        membrane('A1', { pitchDecay: 0.08, octaves: 2.5, decay: 0.5, level: 0.9 }), // floor tom
        membrane('D2', { pitchDecay: 0.06, octaves: 2, decay: 0.4, level: 0.85 }), // low tom
      ],
      R: [
        both(
          noise({ type: 'white', filter: 'highpass', freq: 1800, decay: 0.18, level: 1.3 }),
          membrane('G2', { pitchDecay: 0.02, octaves: 2, decay: 0.1, level: 0.6 }),
        ), // snare
        membrane('G2', { pitchDecay: 0.05, octaves: 2, decay: 0.3, level: 0.8 }), // rack tom
        fm('C6', { harmonicity: 3.5, modulationIndex: 20, decay: 0.06, level: 0.5 }), // rim shot
      ],
      hat: { L: hat(380, 0.05), R: hat(420, 0.09) },
      cymbal: crash(1),
    }),
  },
  {
    name: '808',
    make: ({ membrane, noise, metal, crash, hat }) => ({
      L: [
        membrane('A0', { pitchDecay: 0.12, octaves: 6, decay: 0.9 }), // 808 boom
        membrane('G1', { pitchDecay: 0.1, octaves: 3, decay: 0.5, level: 0.85 }), // low tom
        membrane('C2', { pitchDecay: 0.1, octaves: 3, decay: 0.45, level: 0.8 }), // mid tom
      ],
      R: [
        noise({ type: 'white', filter: 'bandpass', freq: 1300, q: 1.4, decay: 0.16, level: 1.8, pulses: 3 }), // clap
        membrane('F2', { pitchDecay: 0.1, octaves: 3, decay: 0.35, level: 0.75 }), // hi tom
        metal(540, { harmonicity: 1.48, modulationIndex: 2, resonance: 2000, octaves: 0.4, decay: 0.25, level: 0.35 }), // cowbell
      ],
      hat: { L: hat(450, 0.04), R: hat(500, 0.18, 0.45) },
      cymbal: crash(0.8),
    }),
  },
  {
    name: 'LATIN',
    make: ({ membrane, noise, metal, fm, both }) => ({
      L: [
        membrane('D2', { pitchDecay: 0.03, octaves: 3, decay: 0.7 }), // surdo
        membrane('D3', { pitchDecay: 0.01, octaves: 1.6, decay: 0.3, level: 0.8 }), // tumba
        membrane('G3', { pitchDecay: 0.01, octaves: 1.6, decay: 0.25, level: 0.75 }), // conga
      ],
      R: [
        both(
          membrane('E4', { pitchDecay: 0.005, octaves: 1.2, decay: 0.25, level: 0.7 }),
          metal(900, { harmonicity: 2.1, modulationIndex: 6, resonance: 4000, octaves: 0.5, decay: 0.12, level: 0.12 }),
        ), // timbale
        membrane('A4', { pitchDecay: 0.005, octaves: 1.2, decay: 0.12, level: 1.4 }), // bongo
        fm('E6', { harmonicity: 2.4, modulationIndex: 8, decay: 0.05, level: 0.55 }), // clave
      ],
      hat: {
        L: noise({ type: 'white', filter: 'bandpass', freq: 6000, q: 0.8, decay: 0.07, level: 1.6 }), // shaker
        R: noise({ type: 'white', filter: 'bandpass', freq: 8000, q: 0.8, decay: 0.05, level: 1.5 }),
      },
      // ride bell instead of a crash
      cymbal: metal(620, { harmonicity: 3.5, modulationIndex: 12, resonance: 5200, octaves: 0.8, decay: 0.9, level: 0.3 }, 2),
    }),
  },
  {
    name: 'ELECTRO',
    make: ({ membrane, noise, fm, both, crash, hat }) => ({
      L: [
        membrane('C1', { pitchDecay: 0.03, octaves: 8, decay: 0.3 }), // 909 kick
        fm('C3', { harmonicity: 1.5, modulationIndex: 9, decay: 0.28, level: 0.8 }), // FM tom low
        fm('F3', { harmonicity: 1.5, modulationIndex: 9, decay: 0.24, level: 0.75 }), // FM tom mid
      ],
      R: [
        both(
          noise({ type: 'pink', filter: 'highpass', freq: 2500, decay: 0.14, level: 2.6 }),
          membrane('A2', { pitchDecay: 0.01, octaves: 1.5, decay: 0.08, level: 0.9 }),
        ), // 909 snare
        noise({ type: 'white', filter: 'bandpass', freq: 1600, q: 1.2, decay: 0.14, level: 1.6, pulses: 3 }), // 909 clap
        fm('G5', { harmonicity: 3, modulationIndex: 14, decay: 0.07, level: 0.4 }), // zap
      ],
      hat: { L: hat(400, 0.05), R: hat(440, 0.22, 0.45) }, // closed / open
      cymbal: crash(1.2),
    }),
  },
  {
    name: 'TAIKO',
    make: ({ membrane, noise, metal, fm, both }) => ({
      L: [
        membrane('E1', { pitchDecay: 0.1, octaves: 3, decay: 1.1, level: 1.1 }), // ōdaiko
        membrane('A1', { pitchDecay: 0.07, octaves: 2.5, decay: 0.6 }), // nagadō
        membrane('D2', { pitchDecay: 0.05, octaves: 2, decay: 0.4, level: 0.9 }), // nagadō rim side
      ],
      R: [
        both(
          membrane('D4', { pitchDecay: 0.006, octaves: 1, decay: 0.12, level: 1.2 }),
          noise({ type: 'white', filter: 'highpass', freq: 3000, decay: 0.02, level: 0.8 }),
        ), // shime-daiko
        membrane('A4', { pitchDecay: 0.006, octaves: 1, decay: 0.1, level: 1.8 }), // shime, high
        metal(1100, { harmonicity: 1.7, modulationIndex: 4, resonance: 4000, octaves: 0.4, decay: 0.35, level: 0.3 }), // atarigane
      ],
      hat: {
        L: fm('A5', { harmonicity: 2, modulationIndex: 6, decay: 0.03, level: 0.5 }), // kachi clack
        R: fm('D6', { harmonicity: 2, modulationIndex: 6, decay: 0.03, level: 0.45 }),
      },
      // gong instead of a crash
      cymbal: metal(90, { harmonicity: 1.25, modulationIndex: 14, resonance: 900, octaves: 0.5, decay: 2.6, level: 0.16 }, 2),
    }),
  },
  {
    name: 'TABLA',
    make: ({ membrane, noise, metal, both }) => ({
      L: [
        membrane('A1', { pitchDecay: 0.25, octaves: 0.8, decay: 0.6, level: 1.1 }), // bāyāñ "ge"
        membrane('D2', { pitchDecay: 0.2, octaves: 0.7, decay: 0.45 }), // bāyāñ, higher
        membrane('E2', { pitchDecay: 0.01, octaves: 1, decay: 0.08, level: 0.9 }), // "ka", dry slap
      ],
      R: [
        both(
          membrane('C5', { pitchDecay: 0.003, octaves: 0.3, decay: 0.35, level: 1.1 }),
          metal(520, { harmonicity: 1.5, modulationIndex: 2, resonance: 3000, octaves: 0.3, decay: 0.3, level: 0.12 }),
        ), // dāyāñ "na"
        membrane('G4', { pitchDecay: 0.003, octaves: 0.3, decay: 0.15, level: 1.1 }), // "tin"
        both(
          noise({ type: 'white', filter: 'bandpass', freq: 1500, q: 1.5, decay: 0.03, level: 1.2 }),
          membrane('D4', { pitchDecay: 0.004, octaves: 0.5, decay: 0.04, level: 0.7 }),
        ), // "te"
      ],
      hat: {
        L: noise({ type: 'white', filter: 'bandpass', freq: 9000, q: 0.8, decay: 0.1, level: 1.4 }), // ghungroo
        R: noise({ type: 'white', filter: 'bandpass', freq: 10000, q: 0.8, decay: 0.08, level: 1.3 }),
      },
      // manjira (small hand cymbals)
      cymbal: metal(1400, { harmonicity: 2.2, modulationIndex: 6, resonance: 6000, octaves: 0.6, decay: 1.4, level: 0.3 }, 2),
    }),
  },
  {
    name: 'DJEMBE',
    make: ({ membrane, noise, metal, both, crash }) => ({
      L: [
        membrane('C2', { pitchDecay: 0.03, octaves: 2.5, decay: 0.45, level: 1.1 }), // djembe bass
        membrane('G1', { pitchDecay: 0.05, octaves: 3, decay: 0.5 }), // dunun
        membrane('A3', { pitchDecay: 0.008, octaves: 1, decay: 0.2, level: 0.9 }), // djembe tone
      ],
      R: [
        both(
          noise({ type: 'white', filter: 'bandpass', freq: 2200, q: 1.5, decay: 0.06, level: 3 }),
          membrane('E4', { pitchDecay: 0.004, octaves: 0.8, decay: 0.06, level: 1 }),
        ), // djembe slap
        membrane('D4', { pitchDecay: 0.008, octaves: 1, decay: 0.18, level: 1 }), // high tone
        metal(880, { harmonicity: 1.42, modulationIndex: 3, resonance: 3000, octaves: 0.3, decay: 0.3, level: 0.32 }), // agogô bell
      ],
      hat: {
        L: noise({ type: 'white', filter: 'bandpass', freq: 5000, q: 0.7, decay: 0.09, level: 1.4 }), // shekere
        R: noise({ type: 'white', filter: 'bandpass', freq: 6500, q: 0.7, decay: 0.07, level: 1.3 }),
      },
      cymbal: crash(0.9),
    }),
  },
  {
    name: 'STEEL',
    make: ({ noise, fm, crash }) => ({
      L: [
        fm('C4', { harmonicity: 2, modulationIndex: 1.5, decay: 0.6, level: 0.35 }), // steel pan, low
        fm('G4', { harmonicity: 2, modulationIndex: 1.5, decay: 0.5, level: 0.32 }),
        fm('E4', { harmonicity: 2, modulationIndex: 1.5, decay: 0.5, level: 0.32 }),
      ],
      R: [
        fm('C5', { harmonicity: 2, modulationIndex: 1.5, decay: 0.45, level: 0.3 }), // steel pan, high
        fm('E5', { harmonicity: 2, modulationIndex: 1.5, decay: 0.4, level: 0.28 }),
        fm('G5', { harmonicity: 2, modulationIndex: 1.5, decay: 0.4, level: 0.28 }),
      ],
      hat: {
        L: noise({ type: 'white', filter: 'bandpass', freq: 3200, q: 2, decay: 0.03, level: 0.8, pulses: 4 }), // güiro
        R: noise({ type: 'white', filter: 'bandpass', freq: 7000, q: 1, decay: 0.08, level: 1.3 }), // tambourine
      },
      cymbal: crash(1.4),
    }),
  },
]

/**
 * Christmas variant: one short handbell note per hit instead of drums. The
 * notes follow the music's harmony (see HitKits.setXmas).
 */
const PENTA = [0, 2, 4, 7, 9]
const GAIN_CHIME = 0.5

function chimes(out: Tone.ToneAudioNode) {
  // a struck handbell: a pure fundamental that rings ~0.4 s, an octave partial,
  // an inharmonic upper partial (~4.2x) that dies quickly (the bright "ting"
  // of the strike) and a tiny metallic tick. All partials sit at different
  // frequencies, so they never cancel.
  const dest = new Tone.Gain(GAIN_CHIME).connect(out)
  const partial = (decay: number, gain: number) =>
    pool(
      () =>
        new Tone.Synth({ oscillator: { type: 'sine' }, envelope: { attack: 0.001, decay, sustain: 0, release: 0.04 } }).connect(
          new Tone.Gain(gain).connect(dest),
        ),
      6,
    )
  const fund = partial(0.4, 1)
  const octave = partial(0.28, 0.45)
  const strike = partial(0.07, 0.3)
  const tick = pool(
    () =>
      new Tone.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.0005, decay: 0.01, sustain: 0 } }).connect(
        new Tone.Filter({ type: 'highpass', frequency: 5000 }).connect(new Tone.Gain(0.35).connect(dest)),
      ),
    4,
  )
  const bell = (midi: number, t: number, v: number, cents = 0) => {
    const f = Tone.Frequency(midi, 'midi').toFrequency() * Math.pow(2, cents / 1200)
    fund().triggerAttackRelease(f, 0.4, t, v)
    octave().triggerAttackRelease(f * 2, 0.28, t, v)
    strike().triggerAttackRelease(f * 4.2, 0.07, t, v)
    tick().triggerAttackRelease(0.01, t, v)
  }
  return { bell }
}

export class HitKits {
  private build: B
  private built = new Map<number, Kit>()
  private splash: Drum
  private current = -1
  private out: Tone.ToneAudioNode
  private chimeVoices: ReturnType<typeof chimes> | null = null
  private dry: Tone.ToneAudioNode
  private xmas: { bell: (m: number, t: number, v: number, cents?: number) => void; root: number; cents: number } | null = null
  readonly names = KITS.map((k) => k.name)

  private constructor(ctx: AudioContext | OfflineAudioContext, out?: AudioNode) {
    Tone.setContext(ctx)
    // play immediately on a hit, no scheduling look-ahead
    Tone.getContext().lookAhead = 0
    const bus = new Tone.Compressor({ threshold: -18, ratio: 4, attack: 0.002, release: 0.12 })
    if (out) bus.connect(out)
    else bus.toDestination()
    const verb = new Tone.Freeverb({ roomSize: 0.6, dampening: 3000, wet: 0.16 }).connect(bus)
    this.out = new Tone.Gain(0.9).connect(verb)
    // chimes skip the reverb so each one stays a single short sound
    this.dry = new Tone.Gain(0.9).connect(bus)
    this.build = builders(this.out)
    // SLAP: a short splash cymbal on top of any kit
    this.splash = this.build.metal(420, { harmonicity: 5.1, modulationIndex: 40, resonance: 6500, octaves: 1.4, decay: 0.35, level: 0.3 })
  }

  /** `out`: where the hit sounds go (the shared master limiter) */
  static create(ctx: AudioContext | OfflineAudioContext, out?: AudioNode): HitKits {
    return new HitKits(ctx, out)
  }

  private kit(k: number): Kit {
    let kit = this.built.get(k)
    if (!kit) {
      kit = { name: KITS[k].name, ...KITS[k].make(this.build) }
      this.built.set(k, kit)
    }
    return kit
  }

  private index(kit: number): number {
    return ((kit % KITS.length) + KITS.length) % KITS.length
  }

  /** build the kits a song will use up front (during loading, not mid-song) */
  prepare(kits: number[]): void {
    for (const k of kits) this.kit(this.index(k))
  }

  /**
   * Christmas variant on/off. `key` is the song's key (tonic 0 = A); the
   * bells use the major pentatonic of its major (or relative major) key.
   */
  setXmas(on: boolean, key?: { tonic: number; minor: boolean }, tuning = 0): void {
    if (!on) {
      this.xmas = null
      return
    }
    const major = key ? (key.tonic + (key.minor ? 3 : 0)) % 12 : 3 // default C
    let root = 69 + major + 12 // A5 … G#6
    if (root > 92) root -= 12
    this.chimeVoices ??= chimes(this.dry)
    // `tuning`: the recording's offset from A = 440 Hz, so chimes are in tune with it
    this.xmas = { ...this.chimeVoices, root, cents: tuning }
  }

  /** pentatonic scale step i (may span octaves) above the chime root */
  private note(i: number): number {
    const x = this.xmas!
    return x.root - 12 + PENTA[((i % 5) + 5) % 5] + 12 * Math.floor(i / 5)
  }

  /**
   * One chime per hit at the pitch sounding in the music (`pitch`, 0 = A),
   * left hand in A4–G#5, right hand in E5–D#6. Without a pitch, falls back
   * to the key's pentatonic.
   */
  private chime(o: { side: Side; beat: number; pitch?: number }, t: number, vel: number): void {
    let midi: number
    if (o.pitch !== undefined) {
      const lo = o.side === 'L' ? 69 : 76
      midi = lo + ((69 + o.pitch - lo) % 12 + 12) % 12
    } else {
      const step = o.beat < 0 ? 1 : o.beat === 0 ? 0 : o.beat === 2 ? 2 : o.beat === 1 ? 3 : 4
      midi = this.note(step + (o.side === 'R' ? 5 : 0))
    }
    this.xmas!.bell(midi, t, o.beat < 0 ? vel * 0.8 : vel, this.xmas!.cents)
  }

  /** returns true when the kit just changed (for the HUD banner) */
  setKit(kit: number): boolean {
    const k = this.index(kit)
    if (k === this.current) return false
    this.current = k
    return true
  }

  /**
   * Play the drum for a note: its kit, the hand, the beat in the bar, and an
   * optional cymbal. `at` is an AudioContext time; a future `at` puts the
   * drum exactly on the music's beat.
   */
  play(o: { kit: number; side: Side; beat: number; cymbal: boolean; vel: number; at?: number; pitch?: number }): void {
    const kit = this.kit(this.index(o.kit))
    const t = Math.max(Tone.now(), o.at ?? 0)
    const accent = o.beat === 0 ? 1 : o.beat < 0 ? 0.75 : 0.85
    const vel = Math.min(1, o.vel * accent)
    try {
      if (this.xmas) return this.chime(o, t, vel)
      if (o.beat < 0) kit.hat[o.side](t, vel)
      else kit[o.side][o.beat === 0 ? 0 : o.beat === 2 ? 1 : 2](t, vel)
      if (o.cymbal) kit.cymbal(t, vel * 0.8)
    } catch (err) {
      // a dropped hit sound must never break the game loop
      console.warn(err)
    }
  }

  /** velocity for a judged hit */
  static velocity(judgment: Exclude<Judgment, 'miss'>, slap: boolean): number {
    return WEIGHT[judgment] * (slap ? 1.15 : 1)
  }

  /** SLAP: a short splash on top of the drum */
  slap(): void {
    try {
      // Christmas: the hit's own chime is the only sound (no extra layer)
      if (!this.xmas) this.splash(Tone.now(), 0.7)
    } catch (err) {
      console.warn(err)
    }
  }
}
