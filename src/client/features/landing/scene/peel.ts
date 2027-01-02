import { clamp, lerp, smoothstep } from "./drawing";
import { position, type Source, windCarry } from "./papers";

export class Peel {
    private x: number;
    y: number;
    private vx = 0;
    vy = 0;
    private angle: number;
    private spin = 0;
    private flight: { y: number; angle: number; time: number } | null = null;
    private travel = 0;

    constructor(
        private readonly source: Source,
        private readonly width: number,
    ) {
        const { sheet, x, y, radius } = source;
        const center = position(sheet, x + radius, y);
        this.x = center.x;
        this.y = center.y;
        this.angle = sheet.angle;
    }

    get pinned() {
        return this.flight ? undefined : this.source;
    }

    advance(dt: number, end: number, speed: number) {
        const { sheet, x, y, radius, direction, release, headline } =
            this.source;
        const { length, size } = headline;
        if (!this.flight) {
            // Gravity turns the rigid line about its pinned letter. A longer
            // line has more inertia. The torque fades as it turns upright.
            this.spin +=
                (direction * 24 * size * Math.cos(this.angle) * dt) / length;
            this.angle += this.spin * dt;
            const pin = position(sheet, x, y);
            const cx = pin.x + radius * Math.cos(this.angle);
            const cy = pin.y + radius * Math.sin(this.angle);
            this.vx = (cx - this.x) / dt;
            this.vy = (cy - this.y) / dt;
            this.x = cx;
            this.y = cy;
            if (direction * (this.angle - sheet.angle) >= release) {
                this.flight = { y: cy, angle: this.angle, time: 0 };
            }
            return false;
        }

        // Carry the velocity at release. Drag slows the sideways motion
        // while gravity brings the line towards its terminal speed.
        const flight = this.flight;
        flight.time += dt;
        this.vx = lerp(sheet.speed * windCarry, this.vx, Math.exp(-3.5 * dt));
        this.vy += (speed * 1.65 - this.vy) * (1 - Math.exp(-2.8 * dt));
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        const distance = end - length / 2 - flight.y;
        this.travel = clamp((this.y - flight.y) / distance);

        // Start at the angular speed of the falling end. Spread the
        // remaining turn over the descent, right up to contact.
        const turn = (direction * Math.PI) / 2 - flight.angle;
        const rotation = this.spin * flight.time;
        const fraction = rotation / (rotation + turn * (1 - this.travel));
        this.angle = flight.angle + turn * fraction;
        return this.travel === 1;
    }

    pose(target: number, tilt: number) {
        const { sheet, direction, release, headline } = this.source;
        const angle = this.angle;
        const lean = tilt * smoothstep(this.travel);
        const across = Math.cos(angle) + lean * Math.sin(angle);
        const extent = (Math.abs(across) * headline.length) / 2;
        const drift = Math.max(
            this.travel,
            clamp((this.flight?.time ?? 0) / 1.5),
        );
        return {
            x: clamp(
                lerp(this.x, target, smoothstep(drift)),
                extent,
                this.width - extent,
            ),
            y: this.y,
            angle,
            tilt: lean,
            lift: clamp((direction * (angle - sheet.angle)) / release),
        };
    }
}
