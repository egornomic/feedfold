import rainUrl from "../assets/rain.ogg";

export type FlockReason = "discovery" | "finish";

const muteFade = 0.015;

export class SceneAudio {
    private sound: ReturnType<typeof createSound> | null = null;
    private timer = 0;
    private instrument: GainNode | null = null;

    constructor(private readonly failed: () => void) {}

    update(enabled: boolean, night: boolean, amount: number) {
        if (!this.sound && !enabled) {
            return;
        }
        this.sound ??= createSound(() => {
            this.dispose();
            this.failed();
        });
        const { ctx, bed } = this.sound;
        if (enabled && !this.instrument) {
            window.clearTimeout(this.timer);
            this.instrument = new GainNode(ctx, { gain: 0.88 ** 2 });
            this.instrument.connect(ctx.destination);
            void ctx.resume();
        } else if (!enabled && this.instrument) {
            this.instrument.gain.setTargetAtTime(0, ctx.currentTime, muteFade);
            this.instrument = null;
            this.timer = window.setTimeout(() => void ctx.suspend(), 120);
        }
        const rainVolume = (night ? 0.022 : 0.23) * amount;
        bed.gain.setTargetAtTime(
            enabled ? rainVolume : 0,
            ctx.currentTime,
            enabled ? 0.34 : muteFade,
        );
    }

    fadeRain(opacity: number) {
        if (!this.sound || !this.instrument) {
            return;
        }
        const { ctx, fade } = this.sound;
        const gain = fade.gain;
        if (gain.value !== opacity) {
            const now = ctx.currentTime;
            gain.setValueAtTime(gain.value, now);
            gain.linearRampToValueAtTime(opacity, now + 0.01);
        }
    }

    dispose() {
        window.clearTimeout(this.timer);
        this.instrument = null;
        if (this.sound) {
            this.sound.controller.abort();
            void this.sound.ctx.close();
            this.sound = null;
        }
    }

    note(i: number) {
        void this.play([i], 1);
    }

    flock(reason: FlockReason) {
        const volume = 0.56 * (reason === "finish" ? 10 ** (-6 / 20) : 1);
        void this.play([0, 2, 4, 5, 6], volume);
    }

    private async play(keys: number[], volume: number) {
        const instrument = this.instrument;
        if (!instrument || !this.sound) {
            return;
        }
        const { ctx, notes } = this.sound;
        const samples = await notes;
        // Muting cancels any strikes made while the samples were loading.
        if (!samples || instrument !== this.instrument) {
            return;
        }
        const gain = new GainNode(ctx, { gain: volume });
        gain.connect(instrument);
        const start = ctx.currentTime;
        for (const [i, key] of keys.entries()) {
            const source = ctx.createBufferSource();
            source.buffer = samples[key] ?? null;
            const pan = new StereoPannerNode(ctx, { pan: (key - 3) * 0.215 });
            source.connect(pan).connect(gain);
            source.start(start + i * 0.082);
        }
    }
}

// Fetch only after the first request to listen. The keys can play while
// the longer rain recording is still downloading.
function createSound(failed: () => void) {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const bed = new GainNode(ctx, { gain: 0 });
    // The flock fades the rain independently of mute, night and reading progress.
    const fade = new GainNode(ctx);
    bed.connect(fade).connect(ctx.destination);
    const controller = new AbortController();
    const { signal } = controller;

    async function decode(url: string | URL) {
        const response = await fetch(url, { signal });
        return ctx.decodeAudioData(await response.arrayBuffer());
    }

    async function loadRain() {
        const buffer = await decode(rainUrl);
        if (signal.aborted) {
            return;
        }
        const rain = new AudioBufferSourceNode(ctx, { buffer, loop: true });
        rain.connect(bed);
        rain.start();
    }

    function onFailure() {
        if (!signal.aborted) {
            failed();
        }
    }

    const notes = Promise.all(
        Array.from({ length: 7 }, (_, i) =>
            decode(new URL(`../assets/umbrella-${i + 1}.ogg`, import.meta.url)),
        ),
    ).catch(onFailure);
    void loadRain().catch(onFailure);
    return { ctx, bed, fade, notes, controller };
}
