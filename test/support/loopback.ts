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

/** Start `server` on an ephemeral loopback port, close it with the test, return the port. */
export async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestEnd(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // An SDK client keeps its socket alive; without this `close` waits for it forever.
        server.closeAllConnections();
      }),
  );
  return (server.address() as AddressInfo).port;
}

/** A port nothing is listening on (bound and released; fine on a loopback test machine). */
export async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await new Promise<number>((resolve) =>
    probe.listen(0, "127.0.0.1", () => resolve((probe.address() as AddressInfo).port)),
  );
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}
