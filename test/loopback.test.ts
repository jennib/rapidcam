/** The test servers' own helper: a port that `fetch` refuses is not one to test on. */
import type { Server } from "node:http";
import { expect, test } from "vitest";
import { listen, REFUSED_PORTS } from "./support/loopback";

test("the list is what fetch refuses", async () => {
  for (const port of REFUSED_PORTS) {
    const why = await fetch(`http://127.0.0.1:${port}`).catch((e: Error) => String(e.cause));
    expect(why, `${port}`).toContain("bad port");
  }
});

test("a server that is given a refused port asks again", async () => {
  const offered = [6000, 10080, 50123];
  let at = -1;
  let closed = 0;
  const server = {
    listen: (_port: number, _host: string, done: () => void) => {
      at++;
      done();
    },
    address: () => ({ port: offered[at] }),
    close: (done: () => void) => {
      closed++;
      done();
    },
    closeAllConnections: () => {},
  };
  expect(await listen(server as unknown as Server)).toBe(50123);
  expect(closed, "each refused one was let go").toBe(2);
});
