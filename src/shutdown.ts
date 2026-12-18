import { type Operation, silentLogger } from 'olo-logger';
import type {
  Shutdown,
  ShutdownOptions,
  ShutdownPhase,
  ShutdownResult,
  ShutdownTask,
  ShutdownTaskOptions,
} from './types.js';

const PHASES: readonly ShutdownPhase[] = ['stopIntake', 'drain', 'disconnect'];

interface Entry {
  readonly name: string;
  readonly task: ShutdownTask;
}

/** Runs one task as an operation. Resolves with `false` if it failed, and never rejects. */
const runTask = async (
  operation: Operation,
  { name, task }: Entry,
  phase: ShutdownPhase,
  signal: AbortSignal,
  reason: string,
): Promise<boolean> => {
  try {
    await operation.run(name, { attributes: { phase } }, (log) => task({ signal, log, reason }));
    return true;
  } catch {
    // The operation has recorded the error.
    return false;
  }
};

/**
 * Creates the shutdown controller of an app. Create one per app and pass it to the packages that need a task.
 *
 * @example
 * const shutdown = createShutdown({ logger });
 * shutdown.add('neo4j.close', () => driver.close(), { phase: 'disconnect' });
 * await shutdown.run('SIGTERM');
 */
export const createShutdown = (options: ShutdownOptions = {}): Shutdown => {
  const logger = options.logger ?? silentLogger;
  const timeout = options.timeout ?? 30_000;
  const tasks: Record<ShutdownPhase, Set<Entry>> = { stopIntake: new Set(), drain: new Set(), disconnect: new Set() };

  // The index of the phase that has started last. PHASES.length once every phase has ended.
  let started = -1;
  let ended = false;
  let operation: Operation | undefined;
  let running: Promise<ShutdownResult> | undefined;
  let resolveDone: (result: ShutdownResult) => void = () => {};
  const done = new Promise<ShutdownResult>((resolve) => {
    resolveDone = resolve;
  });

  const add = (name: string, task: ShutdownTask, { phase = 'drain' }: ShutdownTaskOptions = {}): (() => void) => {
    const index = PHASES.indexOf(phase);
    if (index === -1) {
      throw new TypeError(`olo-shutdown: unknown phase "${String(phase)}"`);
    }
    if (ended || index <= started) {
      (ended || !operation ? logger : operation).warn('Shutdown task added too late', { task: name, phase });
      return () => {};
    }
    const entry: Entry = { name, task };
    tasks[phase].add(entry);
    return () => {
      tasks[phase].delete(entry);
    };
  };

  const closeLogger = async (): Promise<void> => {
    const given = options.logger;
    // silentLogger is shared, so only a logger passed in is closed. A child logger has no close.
    if (!given || options.closeLogger === false || !('close' in given) || typeof given.close !== 'function') {
      return;
    }
    try {
      await given.close();
    } catch {
      // The logger reports its own failures. Nothing is left to report to.
    }
  };

  const execute = async (reason: string, hasCause: boolean, cause: unknown): Promise<ShutdownResult> => {
    const op = logger.start('shutdown', { attributes: { reason } });
    operation = op;
    op.info('Shutdown started');

    const controller = new AbortController();
    const failed: string[] = [];
    const skipped: string[] = [];
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        resolve();
      }, timeout);
    });
    // Node's timers have unref, so the timer alone doesn't keep the process alive. Browsers return a number.
    (timer as { unref?: () => void }).unref?.();

    let count = 0;
    for (const [index, phase] of PHASES.entries()) {
      started = index;
      const entries = [...tasks[phase]];
      if (timedOut) {
        skipped.push(...entries.map(({ name }) => name));
        continue;
      }
      count += entries.length;
      const pending = new Set(entries);
      const runs = entries.map(async (entry) => {
        const ok = await runTask(op, entry, phase, controller.signal, reason);
        pending.delete(entry);
        if (!ok) {
          failed.push(entry.name);
        }
      });
      await Promise.race([Promise.all(runs), expired]);
      if (timedOut) {
        failed.push(...[...pending].map(({ name }) => name));
      }
    }
    started = PHASES.length;
    clearTimeout(timer);

    // Copies, because tasks still running at the timeout may end later.
    const ok = failed.length === 0 && !timedOut && !hasCause;
    const result: ShutdownResult = { ok, failed: [...failed], skipped: [...skipped], timedOut };
    if (ok) {
      op.succeed({ tasks: count });
    } else {
      const message = timedOut ? 'Shutdown timed out' : hasCause ? 'Shutdown after an error' : 'Shutdown tasks failed';
      op.fail({ message, ...(hasCause ? { cause } : {}), failed: result.failed, skipped: result.skipped, timedOut });
    }
    ended = true;

    await closeLogger();
    resolveDone(result);
    return result;
  };

  return {
    add,
    run: (reason: string, ...cause: unknown[]): Promise<ShutdownResult> => {
      running ??= execute(reason, cause.length > 0, cause[0]);
      return running;
    },
    get isRunning() {
      return running !== undefined;
    },
    done,
  };
};
