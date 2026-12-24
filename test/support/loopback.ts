import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach } from "vitest";

/**
 * Loopback servers for tests that talk real HTTP (the desktop MCP server and its bridge).
 *
 * Everything binds port 0 and reads the number back, so no test competes for a fixed port
 * with another test file running in a sibling worker, or with a real `desktop:dev` on
 * 47823. Whatever a test opens is closed when it ends, last opened first.
 */

const cleanups: (() => Promise<void> | void)[] = [];

/** Run `fn` when the current test ends (cleanups run in reverse order of registration). */
export function onTestEnd(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

afterEach(async () => {
  let first: unknown;
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch (e) {
      first ??= e;
    }
  }
  if (first) throw first;
});

/**
 * Ports `fetch` refuses to talk to ("bad port"), of those a system may hand out. Windows
 * can be set to hand them out from 1024 up, so now and then a test server landed on one
 * and failed with nothing wrong. The list is the Fetch standard's; `loopback.test.ts`
 * holds it to what this Node does.
 */
export const REFUSED_PORTS: ReadonlySet<number> = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

/** Bind `server` to a port of the system's choosing that `fetch` will talk to. */
async function bind(server: Server): Promise<number> {
  for (;;) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    if (!REFUSED_PORTS.has(port)) return port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Start `server` on an ephemeral loopback port, close it with the test, return the port. */
export async function listen(server: Server): Promise<number> {
  const port = await bind(server);
  onTestEnd(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // An SDK client keeps its socket alive; without this `close` waits for it forever.
        server.closeAllConnections();
      }),
  );
  return port;
}

/** A port nothing is listening on (bound and released; fine on a loopback test machine). */
export async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await bind(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}
