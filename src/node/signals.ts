import type { Shutdown } from '../types.js';

type Listener = (...args: unknown[]) => void;

/** The part of Node's `process` that `handleSignals` uses. Specs pass an `EventEmitter`. */
export interface SignalSource {
  on(event: string, listener: Listener): unknown;
  off(event: string, listener: Listener): unknown;
}

/** Options of `handleSignals`. */
export interface HandleSignalsOptions {
  /** The signals that start the shutdown. Default: `['SIGINT', 'SIGTERM']`. */
  signals?: readonly NodeJS.Signals[];
  /** Also start the shutdown on `uncaughtException` and `unhandledRejection`, with the error as cause. Default: `false`. */
  uncaught?: boolean;
  /** Ends the process. Default: `process.exit`. */
  exit?: (code: number) => void;
  /** Where the signals come from. Default: `process`. */
  source?: SignalSource;
}

/**
 * Connects the process to the controller. A signal starts the shutdown, and the process exits once it has ended,
 * however it started: with 0 if the result is `ok`, and with 1 if not. A signal while the shutdown runs exits at
 * once with 1.
 *
 * @returns A function that removes the listeners. Afterwards, the end of a shutdown doesn't exit the process.
 *
 * @example
 * handleSignals(shutdown, { uncaught: true });
 */
export const handleSignals = (controller: Shutdown, options: HandleSignalsOptions = {}): (() => void) => {
  const {
    signals = ['SIGINT', 'SIGTERM'],
    uncaught = false,
    exit = (code: number) => process.exit(code),
    source = process,
  } = options;

  let active = true;
  const listeners = new Map<string, Listener>();
  for (const signal of new Set(signals)) {
    listeners.set(signal, () => {
      if (controller.isRunning) {
        exit(1);
      } else {
        void controller.run(signal);
      }
    });
  }
  if (uncaught) {
    // A cause is passed even if it is undefined, so the shutdown fails.
    listeners.set('uncaughtException', (error) => void controller.run('uncaughtException', error));
    listeners.set('unhandledRejection', (reason) => void controller.run('unhandledRejection', reason));
  }
  for (const [event, listener] of listeners) {
    source.on(event, listener);
  }

  void controller.done.then((result) => {
    if (active) {
      exit(result.ok ? 0 : 1);
    }
  });

  return () => {
    if (!active) {
      return;
    }
    active = false;
    for (const [event, listener] of listeners) {
      source.off(event, listener);
    }
  };
};
