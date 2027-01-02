export async function within<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("The operation timed out.")), 1_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function readerEvents(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The event stream did not return a response body");
  const decoder = new TextDecoder();
  let buffered = "";
  const read = async () => {
    while (!buffered.includes("\n\n")) {
      const result = await reader.read();
      if (result.done) return undefined;
      buffered += decoder.decode(result.value, { stream: true });
    }
    const boundary = buffered.indexOf("\n\n");
    const event = buffered.slice(0, boundary);
    buffered = buffered.slice(boundary + 2);
    return event;
  };
  return { next: () => within(read()), close: () => reader.cancel() };
}
