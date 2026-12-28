/** Stands in for `node:crypto` in `vitest.browser-live.config.ts`. */
export const randomUUID = (): string => crypto.randomUUID();
