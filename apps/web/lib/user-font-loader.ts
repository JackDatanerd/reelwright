// How an uploaded font's bytes are fetched. Set by the font store, read by the font loader; apart from both so that
// neither has to know the other.
type Loader = (fontId: string) => Promise<ArrayBuffer>;
let current: Loader | null = null;
export const setUserFontLoader = (load: Loader): void => { current = load; };
export const userFontLoader = (): Loader | null => current;
