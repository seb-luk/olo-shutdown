/** The part of a Node server that `closeServer` uses. `http.Server` and `https.Server` have it. */
export interface ClosableServer {
  close(callback?: (error?: Error) => void): unknown;
  closeIdleConnections(): void;
  closeAllConnections(): void;
}

/** How often connections that became idle are closed, in milliseconds. */
const SWEEP_INTERVAL = 100;

/**
 * Stops a server from taking new connections and resolves when it has closed. Idle keep-alive connections are
 * closed at once, and running requests may finish. If `signal` aborts first, every connection is closed.
 *
 * A server that isn't running counts as closed.
 *
 * @example
 * shutdown.add('server.close', ({ signal }) => closeServer(webserver, signal), { phase: 'stopIntake' });
 */
export const closeServer = (server: ClosableServer, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const closeAll = () => server.closeAllConnections();
    // A connection that finishes its request after close() stays open as keep-alive. Close those as they become idle.
    const sweep = setInterval(() => server.closeIdleConnections(), SWEEP_INTERVAL);
    sweep.unref();
    server.close((error) => {
      clearInterval(sweep);
      signal?.removeEventListener('abort', closeAll);
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
        reject(error);
      } else {
        resolve();
      }
    });
    server.closeIdleConnections();
    if (signal?.aborted) {
      closeAll();
    } else {
      signal?.addEventListener('abort', closeAll, { once: true });
    }
  });
