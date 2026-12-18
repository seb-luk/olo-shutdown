import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createShutdown } from '../index.js';
import { handleSignals } from './index.js';

const setup = (options: { uncaught?: boolean; signals?: NodeJS.Signals[] } = {}) => {
  const source = new EventEmitter();
  const exit = vi.fn();
  const shutdown = createShutdown();
  const stop = handleSignals(shutdown, { source, exit, ...options });
  return { source, exit, shutdown, stop };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('handleSignals', () => {
  it('starts the shutdown on SIGTERM and exits with 0 when it succeeds', async () => {
    const { source, exit, shutdown } = setup();
    const ran = vi.fn();
    shutdown.add('x', ran);

    source.emit('SIGTERM', 'SIGTERM');
    const result = await shutdown.done;
    await settle();

    expect(ran).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('passes the signal as reason', async () => {
    const { source, shutdown } = setup();
    let reason = '';
    shutdown.add('x', (ctx) => {
      reason = ctx.reason;
    });

    source.emit('SIGINT', 'SIGINT');
    await shutdown.done;

    expect(reason).toBe('SIGINT');
  });

  it('exits with 1 when the shutdown fails', async () => {
    const { source, exit, shutdown } = setup();
    shutdown.add('x', () => {
      throw new Error('boom');
    });

    source.emit('SIGTERM', 'SIGTERM');
    await shutdown.done;
    await settle();

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('exits only after the shutdown has ended', async () => {
    const { source, exit, shutdown } = setup();
    let release: () => void = () => {};
    shutdown.add('slow', () => new Promise<void>((resolve) => (release = resolve)));

    source.emit('SIGTERM', 'SIGTERM');
    await settle();
    expect(exit).not.toHaveBeenCalled();
    release();
    await shutdown.done;
    await settle();

    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('exits when app code starts the shutdown with run', async () => {
    const { exit, shutdown } = setup();

    await shutdown.run('health.failure', new Error('database lost'));
    await settle();

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('exits at once with 1 on a signal while the shutdown runs', async () => {
    const { source, exit, shutdown } = setup();
    shutdown.add('hangs', () => new Promise(() => {}));

    source.emit('SIGTERM', 'SIGTERM');
    source.emit('SIGINT', 'SIGINT');

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(shutdown.isRunning).toBe(true);
  });

  it('listens to SIGINT and SIGTERM by default, each once', () => {
    const { source } = setup({ signals: ['SIGTERM', 'SIGTERM', 'SIGINT'] });

    expect(source.listenerCount('SIGTERM')).toBe(1);
    expect(source.listenerCount('SIGINT')).toBe(1);
    expect(setup().source.eventNames()).toEqual(['SIGINT', 'SIGTERM']);
  });

  it("doesn't listen to uncaught errors by default", () => {
    const { source } = setup();

    expect(source.listenerCount('uncaughtException')).toBe(0);
    expect(source.listenerCount('unhandledRejection')).toBe(0);
  });

  it('starts a failing shutdown on an uncaught exception with uncaught: true', async () => {
    const { source, exit, shutdown } = setup({ uncaught: true });
    let reason = '';
    shutdown.add('x', (ctx) => {
      reason = ctx.reason;
    });

    source.emit('uncaughtException', new Error('boom'));
    const result = await shutdown.done;
    await settle();

    expect(reason).toBe('uncaughtException');
    expect(result.ok).toBe(false);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('fails also for a rejection without a reason', async () => {
    const { source, shutdown } = setup({ uncaught: true });

    source.emit('unhandledRejection', undefined);

    expect((await shutdown.done).ok).toBe(false);
  });

  it('removes every listener, and then no longer exits', async () => {
    const { source, exit, shutdown, stop } = setup({ uncaught: true });

    stop();
    stop();
    await shutdown.run('test');
    await settle();

    expect(source.eventNames()).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
  });
});
