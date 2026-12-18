import type { Logger, Operation } from 'olo-logger';

/**
 * When a task runs. The phases run in this order, and the tasks of one phase run at the same time.
 *
 * - `stopIntake`: stop taking new work, such as closing a server
 * - `drain`: finish the work that is already in the app, such as queues and jobs
 * - `disconnect`: close databases and other clients
 */
export type ShutdownPhase = 'stopIntake' | 'drain' | 'disconnect';

/** What a task gets when it runs. */
export interface ShutdownContext {
  /** Aborts when the timeout runs out. Tasks that can cut their work short listen to it. */
  readonly signal: AbortSignal;
  /** The operation of this task, for notes that belong to it. */
  readonly log: Operation;
  /** Why the shutdown started, such as `SIGTERM`. */
  readonly reason: string;
}

/** A function that runs during the shutdown. It may return a promise. */
export type ShutdownTask = (context: ShutdownContext) => unknown;

/** Options of `add`. */
export interface ShutdownTaskOptions {
  /** When the task runs. Default: `drain`. */
  phase?: ShutdownPhase;
}

/** The part of the controller that packages see. Packages accept this type. */
export interface ShutdownRegistry {
  /**
   * Registers a task and returns a function that removes it.
   *
   * @param name - The name of the operation the task runs as, such as `neo4j.close`
   */
  add(name: string, task: ShutdownTask, options?: ShutdownTaskOptions): () => void;
}

/** What a shutdown resolves with. */
export interface ShutdownResult {
  /** `true` if every task succeeded, and there was no cause and no timeout. */
  readonly ok: boolean;
  /** Names of the tasks that threw, rejected or were still running at the timeout. */
  readonly failed: readonly string[];
  /** Names of the tasks that didn't run, because the timeout ran out before their phase. */
  readonly skipped: readonly string[];
  /** Whether the timeout ran out. */
  readonly timedOut: boolean;
}

/** The controller that `createShutdown` returns. The app creates one and passes it on. */
export interface Shutdown extends ShutdownRegistry {
  /**
   * Starts the shutdown, or returns the one already running. Never rejects.
   *
   * @param reason - Why the shutdown starts, such as `SIGTERM` or `health.failure`
   * @param cause - The error that started the shutdown. If given, even as `undefined`, the result fails.
   */
  run(reason: string, cause?: unknown): Promise<ShutdownResult>;
  /** Whether the shutdown has started. It stays `true` after the end. */
  readonly isRunning: boolean;
  /** Resolves with the result once a shutdown has ended, however it started. Pending until then. */
  readonly done: Promise<ShutdownResult>;
}

/** Options of `createShutdown`. */
export interface ShutdownOptions {
  /** Where the shutdown and its tasks are logged. If it is the app's logger, it is closed at the end. Default: silent. */
  logger?: Logger;
  /** Set `false` to keep the logger open after the shutdown, for example in specs. Default: `true`. */
  closeLogger?: boolean;
  /** Milliseconds the whole shutdown may take. Default: `30_000`. */
  timeout?: number;
}
