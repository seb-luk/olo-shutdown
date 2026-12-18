/**
 * The global APIs the core uses beyond standard JavaScript. Browsers and server runtimes all have them.
 *
 * Only `tsconfig.lib.json` reads this file. It checks the core without DOM and Node types, so a global that is
 * missing here can't be used by accident. With DOM or Node types, the real declarations are used instead.
 */

interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

declare const AbortController: {
  new (): { readonly signal: AbortSignal; abort(reason?: unknown): void };
};

declare function setTimeout(handler: () => void, timeout?: number): unknown;
declare function clearTimeout(id: unknown): void;
