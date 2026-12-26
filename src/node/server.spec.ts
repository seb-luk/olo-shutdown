import { Agent, createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServer } from './index.js';

const servers: Server[] = [];

const listen = async (handler: Parameters<typeof createServer>[1] = (_, res) => res.end('ok')) => {
  const server = createServer(handler);
  servers.push(server);
  // A connection whose request hasn't arrived counts as idle, so the specs wait for it.
  const requested = new Promise<void>((resolve) => server.once('request', () => resolve()));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, port, requested };
};

const get = (port: number, agent?: Agent) =>
  new Promise<string>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, agent }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve(body));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });

const isClosed = (server: Server) => !server.listening;

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

describe('closeServer', () => {
  it('closes a server without connections', async () => {
    const { server } = await listen();

    await closeServer(server);

    expect(isClosed(server)).toBe(true);
  });

  it("doesn't wait for an idle keep-alive connection", async () => {
    const { server, port } = await listen();
    const agent = new Agent({ keepAlive: true });
    await get(port, agent);

    const started = Date.now();
    await closeServer(server);

    expect(Date.now() - started).toBeLessThan(1000);
    agent.destroy();
  });

  it('lets a running request finish', async () => {
    let respond: () => void = () => {};
    const { server, port, requested } = await listen((_, res) => {
      respond = () => res.end('late');
    });
    const response = get(port);
    await requested;

    let closed = false;
    const closing = closeServer(server).then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    respond();

    expect(await response).toBe('late');
    const started = Date.now();
    await closing;
    expect(closed).toBe(true);
    // The connection of the request stays open as keep-alive, unless closeServer closes it once it is idle.
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('closes every connection when the signal aborts', async () => {
    const { server, port, requested } = await listen(() => {});
    const response = get(port).catch((error: Error) => error);
    await requested;
    const controller = new AbortController();

    const closing = closeServer(server, controller.signal);
    controller.abort();
    await closing;

    expect(isClosed(server)).toBe(true);
    expect(await response).toBeInstanceOf(Error);
  });

  it('closes every connection at once when the signal has already aborted', async () => {
    const { server, port, requested } = await listen(() => {});
    const response = get(port).catch((error: Error) => error);
    await requested;

    await closeServer(server, AbortSignal.abort());

    expect(await response).toBeInstanceOf(Error);
  });

  it('counts a server that is not running as closed', async () => {
    const server = createServer();

    await expect(closeServer(server)).resolves.toBeUndefined();
  });
});
