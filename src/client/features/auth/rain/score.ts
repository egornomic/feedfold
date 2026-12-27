// Two filtered noise beds and seven tuned, damped resonators. No audio
// context is created before an explicit request to listen.
export class Score {
    private sound: ReturnType<typeof synthesize> | null = null;
    private timer = 0;
    private playing = false;
    private night = false;

    update(enabled: boolean, night: boolean, amount: number) {
        this.night = night;
        if (!this.sound && !enabled) {
            return;
        }
        this.sound ??= synthesize();
        const { ctx, bus, bed } = this.sound;
        if (enabled !== this.playing) {
            this.playing = enabled;
            window.clearTimeout(this.timer);
            if (enabled) {
                void ctx.resume();
                this.note(2, 0.53);
                this.note(4, 0.37, 0.135);
            } else {
                this.timer = window.setTimeout(() => void ctx.suspend(), 530);
            }
        }
        bus.gain.setTargetAtTime(enabled ? 0.61 : 0, ctx.currentTime, 0.075);
        bed.gain.setTargetAtTime(
            (night ? 0.022 : 0.23) * amount,
            ctx.currentTime,
            0.34,
        );
    }
    dispose() {
        window.clearTimeout(this.timer);
        if (this.sound) {
            void this.sound.ctx.close();
        }
    }
    note(i: number, volume = 1, delay = 0) {
        if (!this.playing || !this.sound) {
            return;
        }
        const { ctx: a, bus, reverb } = this.sound;
        const t = a.currentTime + delay;
        const seq = [261.63, 293.66, 349.23, 392, 440, 523.25, 587.33];
        const pan = a.createStereoPanner();
        pan.pan.value = (i - 3) * 0.215;
        pan.connect(bus);
        pan.connect(reverb);
        const root = (seq[i] ?? 440) * (this.night ? 1.5 : 1);
        for (const [ratio, strength, decay] of [
            [1, 0.25, 1.9],
            [2.005, 0.087, 0.94],
            [3.92, 0.025, 0.32],
            [5.41, 0.016, 0.12],
        ] as const) {
            const o = a.createOscillator(),
                v = a.createGain();
            o.frequency.value = root * ratio;
            v.gain.setValueAtTime(0.0001, t);
            v.gain.exponentialRampToValueAtTime(strength * volume, t + 0.009);
            v.gain.exponentialRampToValueAtTime(0.0001, t + decay);
            o.connect(v).connect(pan);
            o.start(t);
            o.stop(t + decay + 0.02);
        }
    }

    chord(reverse: boolean) {
        const keys = reverse ? [6, 5, 4, 2, 0] : [0, 2, 4, 5, 6];
        for (const [i, v] of keys.entries()) {
            this.note(v, 0.42, i * 0.082);
        }
    }
}

function synthesize() {
    const a = new AudioContext();
    const bus = a.createGain();
    bus.gain.value = 0;
    bus.connect(a.destination);
    const send = a.createConvolver();
    const length = Math.floor(a.sampleRate * 1.65);
    const impulse = a.createBuffer(2, length, a.sampleRate);
    for (let k = 0; k < 2; k++) {
        const channel = impulse.getChannelData(k);
        for (let j = 0; j < length; j++) {
            channel[j] = (Math.random() * 2 - 1) * (1 - j / length) ** 3 * 0.5;
        }
    }
    send.buffer = impulse;
    const wet = a.createGain();
    wet.gain.value = 0.29;
    send.connect(wet).connect(bus);
    const noise = a.createBuffer(2, a.sampleRate * 5, a.sampleRate);
    for (let k = 0; k < 2; k++) {
        const channel = noise.getChannelData(k);
        for (let i = 0; i < channel.length; i++) {
            channel[i] = Math.random() * 2 - 1;
        }
    }
    const rain = a.createBufferSource();
    rain.buffer = noise;
    rain.loop = true;
    const filter = a.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 1800;
    const rumble = a.createBiquadFilter();
    rumble.type = "lowpass";
    rumble.frequency.value = 265;
    const soft = a.createGain();
    soft.gain.value = 0.36;
    const bed = a.createGain();
    bed.gain.value = 0.24;
    rain.connect(filter).connect(soft).connect(bed);
    rain.connect(rumble).connect(bed);
    bed.connect(bus);
    rain.start();
    return { ctx: a, bus, reverb: send, bed };
}
