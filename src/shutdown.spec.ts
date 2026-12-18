import { createLogger, type Logger, memoryOutput, silentLogger } from 'olo-logger';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createShutdown, type ShutdownContext, type ShutdownOptions, type ShutdownRegistry } from './index.js';

const setup = (options: ShutdownOptions = {}) => {
  const output = memoryOutput();
  const onError = vi.fn();
  const logger = createLogger({ app: 'test', outputs: [output], onError });
  const shutdown = createShutdown({ logger, ...options });
  const byOperation = (name: string) => output.records.filter((record) => record.operation === name);
  return { shutdown, logger, records: output.records, byOperation, onError };
};

/** A promise that the spec resolves itself. */
const deferred = () => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('phases', () => {
  it('runs the phases in order, whatever the order of registration', async () => {
    const { shutdown } = setup();
    const order: string[] = [];
    shutdown.add('db', () => order.push('disconnect'), { phase: 'disconnect' });
    shutdown.add('jobs', () => order.push('drain'));
    shutdown.add('server', () => order.push('stopIntake'), { phase: 'stopIntake' });

    await shutdown.run('test');

    expect(order).toEqual(['stopIntake', 'drain', 'disconnect']);
  });

  it('starts a phase only when every task of the phase before has ended', async () => {
    const { shutdown } = setup();
    const slow = deferred();
    const order: string[] = [];
    shutdown.add(
      'server',
      async () => {
        await slow.promise;
        order.push('server closed');
      },
      { phase: 'stopIntake' },
    );
    shutdown.add('db', () => order.push('db closed'), { phase: 'disconnect' });

    const result = shutdown.run('test');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order).toEqual([]);
    slow.resolve();
    await result;

    expect(order).toEqual(['server closed', 'db closed']);
  });

  it('runs the tasks of one phase at the same time', async () => {
    const { shutdown } = setup();
    const first = deferred();
    const started: string[] = [];
    shutdown.add(
      'a',
      async () => {
        started.push('a');
        await first.promise;
      },
      { phase: 'disconnect' },
    );
    shutdown.add(
      'b',
      () => {
        started.push('b');
      },
      { phase: 'disconnect' },
    );

    const result = shutdown.run('test');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(started).toEqual(['a', 'b']);
    first.resolve();

    expect((await result).ok).toBe(true);
  });

  it('uses drain as the default phase', async () => {
    const { shutdown, byOperation } = setup();
    shutdown.add('jobs', () => {});

    await shutdown.run('test');

    expect(byOperation('jobs')[0]?.attributes).toEqual({ reason: 'test', phase: 'drain' });
  });

  it('throws a TypeError for an unknown phase', () => {
    const { shutdown } = setup();
    // @ts-expect-error: a caller without types can pass anything
    expect(() => shutdown.add('x', () => {}, { phase: 'later' })).toThrow(TypeError);
  });
});

describe('tasks', () => {
  it('runs every task even if some throw or reject, and lists the failed ones', async () => {
    const { shutdown } = setup();
    const ran: string[] = [];
    shutdown.add(
      'throws',
      () => {
        throw new Error('boom');
      },
      { phase: 'stopIntake' },
    );
    shutdown.add('rejects', () => Promise.reject(new Error('boom')));
    shutdown.add(
      'works',
      () => {
        ran.push('works');
      },
      { phase: 'disconnect' },
    );

    const result = await shutdown.run('test');

    expect(ran).toEqual(['works']);
    expect(result).toEqual({ ok: false, failed: ['throws', 'rejects'], skipped: [], timedOut: false });
  });

  it('runs each task as an operation inside the shutdown operation, and gives it that operation', async () => {
    const { shutdown, byOperation } = setup();
    shutdown.add('db.close', ({ log }) => log.info('Closing'), { phase: 'disconnect' });

    await shutdown.run('test');

    const [main] = byOperation('shutdown').filter((record) => record.outcome);
    const [note, end] = byOperation('db.close');
    expect(note?.message).toBe('Closing');
    expect(end).toMatchObject({ outcome: 'success', parentId: main?.spanId, traceId: main?.traceId });
  });

  it('records a failed task with its error', async () => {
    const { shutdown, byOperation } = setup();
    shutdown.add('db.close', () => {
      throw new Error('boom');
    });

    await shutdown.run('test');

    expect(byOperation('db.close')[0]).toMatchObject({ outcome: 'failed', result: { message: 'boom' } });
  });

  it('gives the task the reason and an abort signal', async () => {
    const { shutdown } = setup();
    let context: ShutdownContext | undefined;
    shutdown.add('x', (ctx) => {
      context = ctx;
    });

    await shutdown.run('SIGTERM');

    expect(context?.reason).toBe('SIGTERM');
    expect(context?.signal.aborted).toBe(false);
  });

  it('runs two tasks with the same name', async () => {
    const { shutdown } = setup();
    const ran = vi.fn();
    shutdown.add('same', ran);
    shutdown.add('same', ran);

    await shutdown.run('test');

    expect(ran).toHaveBeenCalledTimes(2);
  });

  it('removes a task, and ignores a second remove', async () => {
    const { shutdown } = setup();
    const ran = vi.fn();
    const remove = shutdown.add('x', ran);
    remove();
    remove();

    await shutdown.run('test');

    expect(ran).not.toHaveBeenCalled();
  });

  it('ignores a remove after the shutdown', async () => {
    const { shutdown } = setup();
    const remove = shutdown.add('x', () => {});
    await shutdown.run('test');

    expect(() => remove()).not.toThrow();
  });

  it('runs a task added during the shutdown for a later phase', async () => {
    const { shutdown } = setup();
    const ran = vi.fn();
    shutdown.add(
      'server',
      () => {
        shutdown.add('late', ran, { phase: 'disconnect' });
      },
      { phase: 'stopIntake' },
    );

    await shutdown.run('test');

    expect(ran).toHaveBeenCalledOnce();
  });

  it("warns about a task added for a phase that has started, and doesn't run it", async () => {
    const { shutdown, records } = setup();
    const ran = vi.fn();
    shutdown.add('jobs', () => {
      shutdown.add('late', ran, { phase: 'drain' });
    });

    await shutdown.run('test');

    expect(ran).not.toHaveBeenCalled();
    expect(records).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        operation: 'shutdown',
        message: 'Shutdown task added too late',
        attributes: { reason: 'test', task: 'late', phase: 'drain' },
      }),
    );
  });

  it("warns about a task added after the shutdown, and doesn't run it", async () => {
    const { shutdown, records } = setup({ closeLogger: false });
    await shutdown.run('test');
    const ran = vi.fn();

    const remove = shutdown.add('late', ran, { phase: 'disconnect' });
    remove();

    expect(ran).not.toHaveBeenCalled();
    expect(records.at(-1)).toMatchObject({ level: 'warn', message: 'Shutdown task added too late' });
  });
});

describe('run', () => {
  it('starts the shutdown once, and returns the same promise with the first reason', async () => {
    const { shutdown, byOperation } = setup();
    const ran = vi.fn();
    shutdown.add('x', ran);

    const first = shutdown.run('SIGTERM');
    const second = shutdown.run('SIGINT', new Error('ignored'));

    expect(second).toBe(first);
    expect((await second).ok).toBe(true);
    expect(ran).toHaveBeenCalledOnce();
    expect(byOperation('shutdown').at(-1)?.attributes).toEqual({ reason: 'SIGTERM' });
  });

  it('reports isRunning from the start on, also after the end', async () => {
    const { shutdown } = setup();
    expect(shutdown.isRunning).toBe(false);

    const result = shutdown.run('test');
    expect(shutdown.isRunning).toBe(true);
    await result;

    expect(shutdown.isRunning).toBe(true);
  });

  it('writes a started note, and ends with success and the number of tasks', async () => {
    const { shutdown, byOperation } = setup();
    shutdown.add('a', () => {});
    shutdown.add('b', () => {}, { phase: 'disconnect' });

    expect(await shutdown.run('SIGTERM')).toEqual({ ok: true, failed: [], skipped: [], timedOut: false });

    const [note, end] = byOperation('shutdown');
    expect(note).toMatchObject({ level: 'info', message: 'Shutdown started', attributes: { reason: 'SIGTERM' } });
    expect(end).toMatchObject({ outcome: 'success', result: { tasks: 2 }, attributes: { reason: 'SIGTERM' } });
  });

  it('fails with a cause, records it, and still runs every task', async () => {
    const { shutdown, byOperation } = setup();
    const ran = vi.fn();
    shutdown.add('x', ran);

    const result = await shutdown.run('health.failure', new Error('database lost'));

    expect(ran).toHaveBeenCalledOnce();
    expect(result).toEqual({ ok: false, failed: [], skipped: [], timedOut: false });
    expect(byOperation('shutdown').at(-1)).toMatchObject({
      outcome: 'failed',
      result: { message: 'Shutdown after an error', cause: { message: 'database lost' } },
    });
  });

  it('counts an undefined cause as a cause', async () => {
    const { shutdown } = setup();

    expect((await shutdown.run('unhandledRejection', undefined)).ok).toBe(false);
  });

  it('fails when a task fails, and names it in the record', async () => {
    const { shutdown, byOperation } = setup();
    shutdown.add('db.close', () => Promise.reject(new Error('boom')));

    await shutdown.run('test');

    expect(byOperation('shutdown').at(-1)).toMatchObject({
      outcome: 'failed',
      result: { message: 'Shutdown tasks failed', failed: ['db.close'], skipped: [], timedOut: false },
    });
  });

  it('never rejects', async () => {
    const { shutdown } = setup();
    shutdown.add('x', () => {
      throw 'not an error';
    });

    await expect(shutdown.run('test')).resolves.toMatchObject({ ok: false });
  });
});

describe('done', () => {
  it('stays pending while no shutdown has started', async () => {
    const { shutdown } = setup();
    const settled = vi.fn();
    void shutdown.done.then(settled);

    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(settled).not.toHaveBeenCalled();
  });

  it('resolves with the result of run, after the logger is closed', async () => {
    const { shutdown, logger } = setup();
    const close = vi.spyOn(logger, 'close');
    shutdown.add('x', () => {
      throw new Error('boom');
    });

    const result = await shutdown.run('test');

    await expect(shutdown.done).resolves.toBe(result);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('timeout', () => {
  it('aborts the signal, fails running tasks, skips later phases and stops waiting', async () => {
    vi.useFakeTimers();
    const { shutdown, byOperation } = setup({ timeout: 1000 });
    let signal: AbortSignal | undefined;
    const later = vi.fn();
    shutdown.add('hangs', (ctx) => {
      signal = ctx.signal;
      return new Promise(() => {});
    });
    shutdown.add('quick', () => {});
    shutdown.add('db.close', later, { phase: 'disconnect' });

    const running = shutdown.run('test');
    await vi.advanceTimersByTimeAsync(1000);
    const result = await running;

    expect(signal?.aborted).toBe(true);
    expect(later).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, failed: ['hangs'], skipped: ['db.close'], timedOut: true });
    expect(byOperation('shutdown').at(-1)).toMatchObject({
      outcome: 'failed',
      result: { message: 'Shutdown timed out', timedOut: true },
    });
  });

  it('covers the whole shutdown, not each task', async () => {
    vi.useFakeTimers();
    const { shutdown } = setup({ timeout: 1000 });
    const wait = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));
    shutdown.add('server', wait(600), { phase: 'stopIntake' });
    shutdown.add('db', wait(600), { phase: 'disconnect' });

    const running = shutdown.run('test');
    await vi.advanceTimersByTimeAsync(1000);

    expect(await running).toMatchObject({ failed: ['db'], timedOut: true });
  });

  it('uses 30 seconds by default', async () => {
    vi.useFakeTimers();
    const { shutdown } = setup();
    shutdown.add('hangs', () => new Promise(() => {}));

    const running = shutdown.run('test');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(shutdown.isRunning).toBe(true);
    await vi.advanceTimersByTimeAsync(1);

    expect((await running).timedOut).toBe(true);
  });

  it('clears the timer when the shutdown ends in time', async () => {
    vi.useFakeTimers();
    const { shutdown } = setup();
    shutdown.add('x', () => {});

    await shutdown.run('test');

    expect(vi.getTimerCount()).toBe(0);
  });

  it("doesn't keep the process alive with its timer", async () => {
    const original = globalThis.setTimeout;
    const timers: NodeJS.Timeout[] = [];
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, ms?: number) => {
      const timer = original(handler, ms);
      timers.push(timer);
      return timer;
    }) as typeof setTimeout);
    const { shutdown } = setup();
    shutdown.add('hangs', () => new Promise(() => {}));

    void shutdown.run('test');
    spy.mockRestore();

    expect(timers).toHaveLength(1);
    expect(timers[0]?.hasRef()).toBe(false);
    clearTimeout(timers[0]);
  });
});

describe('logger', () => {
  it('closes the logger last, after the shutdown record is written', async () => {
    const { shutdown, logger, records } = setup();
    let countAtClose = -1;
    vi.spyOn(logger, 'close').mockImplementation(async () => {
      countAtClose = records.length;
    });

    await shutdown.run('test');

    expect(countAtClose).toBe(records.length);
    expect(records.at(-1)).toMatchObject({ operation: 'shutdown', outcome: 'success' });
  });

  it('keeps the logger open with closeLogger: false', async () => {
    const { shutdown, logger } = setup({ closeLogger: false });
    const close = vi.spyOn(logger, 'close');

    await shutdown.run('test');

    expect(close).not.toHaveBeenCalled();
  });

  it("doesn't close a child logger, which has no close", async () => {
    const { logger } = setup();
    const child = logger.child({ component: 'shutdown' });
    const close = vi.spyOn(logger, 'close');

    await createShutdown({ logger: child }).run('test');

    expect(close).not.toHaveBeenCalled();
  });

  it('never closes the shared silent logger', async () => {
    const close = vi.spyOn(silentLogger as Logger & { close(): Promise<void> }, 'close');

    await createShutdown().run('test');

    expect(close).not.toHaveBeenCalled();
    close.mockRestore();
  });

  it('survives a logger whose close rejects', async () => {
    const { shutdown, logger } = setup();
    vi.spyOn(logger, 'close').mockRejectedValue(new Error('disk full'));

    await expect(shutdown.run('test')).resolves.toMatchObject({ ok: true });
  });
});

describe('types', () => {
  it('lets a package accept only the registry', () => {
    const { shutdown } = setup();
    const accept = (registry: ShutdownRegistry) => registry;

    expectTypeOf(accept(shutdown)).toEqualTypeOf<ShutdownRegistry>();
    // @ts-expect-error: the registry can't start a shutdown
    accept(shutdown).run;
  });
});
