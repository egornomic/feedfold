export function shareRequest<T>(
    requests: Map<string, Promise<T>>,
    key: string,
    start: () => Promise<T>,
): Promise<T> {
    const current = requests.get(key);
    if (current !== undefined) {
        return current;
    }
    const result = start().finally(() => {
        requests.delete(key);
    });
    requests.set(key, result);
    return result;
}
