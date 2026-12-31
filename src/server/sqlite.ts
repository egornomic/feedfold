export type Row = Record<string, unknown>;

export function now(): string {
    return new Date().toISOString();
}

export function toBoolean(value: unknown): boolean {
    return value === 1;
}
