/** The part of a Durable Object's storage the container object uses. It outlives the object, as the real one does. */
export function fakeStorage() {
  const kept = new Map<string, unknown>();
  return {
    kept,
    get: async (k: string) => kept.get(k),
    put: async (k: string, v: unknown) => { kept.set(k, v); },
    delete: async (k: string | string[]) => { for (const x of [k].flat()) kept.delete(x); },
  };
}
