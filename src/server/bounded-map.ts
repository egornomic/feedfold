// Keep the most recent writes. Replacing a key renews its place in the queue.
export class BoundedMap<K, V> extends Map<K, V> {
    constructor(private readonly capacity: number) {
        super();
    }

    override set(key: K, value: V) {
        this.delete(key);
        super.set(key, value);
        if (this.size > this.capacity) {
            const oldest = this.keys().next();
            if (!oldest.done) {
                this.delete(oldest.value);
            }
        }
        return this;
    }
}
