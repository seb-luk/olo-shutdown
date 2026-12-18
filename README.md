# olo-shutdown

Stops your app in a defined order. When the app is asked to stop, it stops taking new work, runs the shutdown tasks that your app and its packages registered, closes the logger, and exits with a code that says how it went.

> [!NOTE]
> This repository is a public distribution mirror of `olo-shutdown`. Core development takes place in a private monorepo; commits here correspond to tagged releases and verified syncs.

## Installation

```sh
npm install olo-shutdown
```

The package is ESM only. `olo-shutdown` runs in browsers and server runtimes. `olo-shutdown/node` needs Node 18.2 or newer. It logs through [`olo-logger`](https://github.com/seb-luk/olo-logger).

## Use it in an app

Create one controller in your app, and pass it to the packages that need to close something:

```ts
import { createLogger, jsonOutput } from 'olo-logger';
import { createShutdown } from 'olo-shutdown';
import { closeServer, handleSignals } from 'olo-shutdown/node';

const logger = createLogger({ app: 'olo-content', outputs: [jsonOutput()] });
const shutdown = createShutdown({ logger });

// Packages register their own tasks.
const neo4j = new Neo4jClient(db, { logger, shutdown });

const webserver = app.listen(3000);
shutdown.add('server.close', ({ signal }) => closeServer(webserver, signal), { phase: 'stopIntake' });

handleSignals(shutdown, { uncaught: true });
```

On `SIGINT` or `SIGTERM`, the shutdown runs, the logger is closed, and the process exits with 0 if everything succeeded and with 1 if not.

| Option | Meaning | Default |
| --- | --- | --- |
| `logger` | Where the shutdown and its tasks are logged. Your app's logger is closed at the end. | silent |
| `closeLogger` | Set `false` to keep the logger open after the shutdown | `true` |
| `timeout` | Milliseconds the whole shutdown may take | `30_000` |

## Tasks and phases

A task is a function with a name. It may return a promise. Its phase says when it runs:

| Phase | For | Example |
| --- | --- | --- |
| `stopIntake` | Stop taking new work | Close the web server, stop consuming a queue |
| `drain` | Finish the work that is already in the app | Write a buffer, finish running jobs |
| `disconnect` | Close connections | Close databases and other clients |

The phases run one after the other. The tasks of one phase run at the same time. The default phase is `drain`.

```ts
const remove = shutdown.add('cache.flush', () => cache.flush());

remove(); // the task no longer runs
```

- A task that throws or rejects doesn't stop the others. It is listed in the result.
- Every task runs as an operation with its name, inside a `shutdown` operation. Each task gets that operation as `log`, for notes that belong to it.
- A task added for a phase that has already started doesn't run. The controller writes a warning.

A task gets a context:

| Field | Meaning |
| --- | --- |
| `signal` | An `AbortSignal` that aborts when the timeout runs out. Use it to cut work short. |
| `log` | The operation of the task |
| `reason` | Why the shutdown started, such as `SIGTERM` |

Register a function, not a method, so it keeps `this`: `() => this.driver.close()`, not `this.close`.

## Start a shutdown

`handleSignals` starts the shutdown on signals. Your app can also start it, for example when it can't work any longer:

```ts
const result = await shutdown.run('health.failure', error);
// { ok: false, failed: [], skipped: [], timedOut: false }
```

- `run` starts the shutdown once. Later calls return the same promise, with the first reason.
- `run` never rejects. Everything that went wrong is in the result and in the log.
- The second argument is the error that caused the shutdown. With one, the result fails, but every task still runs.
- `shutdown.isRunning` is `true` from the start on. A readiness endpoint can report it.
- `shutdown.done` resolves with the result once a shutdown has ended, however it started.

If the timeout runs out, the abort signal fires, tasks still running count as failed, the phases after it are skipped, and `timedOut` is `true`.

## Node

### `handleSignals(shutdown, options?)`

Connects the process to the controller, and returns a function that disconnects it.

| Option | Meaning | Default |
| --- | --- | --- |
| `signals` | The signals that start the shutdown | `['SIGINT', 'SIGTERM']` |
| `uncaught` | Also start the shutdown on `uncaughtException` and `unhandledRejection`, which then fails | `false` |
| `exit` | Ends the process | `process.exit` |
| `source` | Where the signals come from | `process` |

- The process exits once the shutdown has ended and the logger is closed, also when your app started the shutdown with `run`.
- A second signal while the shutdown runs exits at once with 1. Press Ctrl+C twice to stop a shutdown that hangs.
- Don't call `process.exit` in a task. Records that the logger hasn't written yet would be lost.

### `closeServer(server, signal?)`

Stops a Node `http.Server` or `https.Server` and resolves when it has closed. It works with Koa, Express and Hono's Node adapter.

- It stops taking new connections, closes idle keep-alive connections, and lets running requests finish.
- If `signal` aborts first, it closes every connection.
- A server that isn't running counts as closed.

## In a package

A package accepts the controller as `ShutdownRegistry`, which only has `add`. Without one, it registers nothing. Keep the function that `add` returns, and give the package a `close()` of its own:

```ts
import type { Logger } from 'olo-logger';
import type { ShutdownRegistry } from 'olo-shutdown';

export class Neo4jClient {
  #removeShutdownTask?: () => void;

  constructor(db: Database, { logger, shutdown }: { logger?: Logger; shutdown?: ShutdownRegistry } = {}) {
    this.#removeShutdownTask = shutdown?.add('neo4j.close', () => this.#driver.close(), { phase: 'disconnect' });
  }

  async close(): Promise<void> {
    this.#removeShutdownTask?.();
    await this.#driver.close();
  }
}
```

A package that closes a connection uses the phase `disconnect`, so it doesn't close it while other tasks still use it.

## Moving from 0.1 to 0.2

Version 0.2 is a rewrite without `http-graceful-shutdown`.

| 0.1 | 0.2 |
| --- | --- |
| `new OloShutdown(server)`, shared through static fields | `createShutdown({ logger })`, created once by the app and passed on |
| `configureShutdownController(server)` | `shutdown.add('server.close', ({ signal }) => closeServer(server, signal), { phase: 'stopIntake' })` and `handleSignals(shutdown)` |
| `addShutdownRoutine(routine, 1)` | `shutdown.add('name', task, { phase: 'disconnect' })` |
| Priorities `1`, `2`, `3`, one routine after the other | Phases `stopIntake`, `drain`, `disconnect`, the tasks of one phase at the same time |
| The routine gets the logger | The task gets `{ signal, log, reason }` |
| A failing routine stops the rest | Every task runs, failures are in the result |
| Always exits with 0 | Exits with 1 if a task failed, the timeout ran out or an error caused the shutdown |
| The logger isn't closed | The logger is closed at the end |
| `ShutdownHandler` | `ShutdownRegistry` |

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```
