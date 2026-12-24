#!/usr/bin/env python3
"""Open pages for the stress suite, in a process of their own (so that reading them does not slow the load down).

``pages.py <port> <count> <report.json>`` keeps ``count`` pages on /api/org/stream as a browser does: each remembers the last
number it saw, and after a resync or a dropped connection it comes back with it. On SIGTERM it writes, per page, what
arrived, the last number, how often it had to come back and any number out of order; and for the first page when each
message id arrived (monotonic seconds: the same clock in every process of this machine).
"""

import asyncio
import json
import re
import signal
import sys
import time

MESSAGE = re.compile(rb"\bmsg_[A-Za-z0-9_-]+")


class Page:
    def __init__(self, number, port, arrivals=None):
        self.name, self.port, self.arrivals = f"stress-page-{number:03d}", port, arrivals
        self.last, self.frames, self.opened, self.resyncs, self.disorder, self.refused = None, 0, 0, 0, 0, 0

    async def run(self):
        while True:
            try:
                await self.read_once()
            except (OSError, asyncio.IncompleteReadError):
                pass   # (the office went away: come back, as EventSource does)
            await asyncio.sleep(0.5)

    async def read_once(self):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port, limit=4 << 20)
        try:
            since = "" if self.last is None else f"&since={self.last}"
            writer.write(f"GET /api/org/stream?client={self.name}{since} HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n\r\n".encode())
            await writer.drain()
            if b" 200 " not in await reader.readline():
                self.refused += 1
                return
            self.opened += 1
            while line := await reader.readline():
                if line.startswith(b"id:"):
                    number = int(line[3:])
                    if self.last is not None and number <= self.last:
                        self.disorder += 1
                    self.last = number
                elif line.startswith(b"data:"):
                    self.frames += 1
                    if b'"type":"resync"' in line.replace(b" ", b""):
                        self.resyncs += 1
                        self.last = None    # (a page reads the state again and goes on from now)
                    elif self.arrivals is not None:
                        for hit in MESSAGE.findall(line):
                            self.arrivals.setdefault(hit.decode(), time.monotonic())
        finally:
            writer.close()

    def report(self):
        return {name: getattr(self, name) for name in ("name", "last", "frames", "opened", "resyncs", "disorder", "refused")}


async def main(port, count, path):
    arrivals = {}
    pages = [Page(number, port, arrivals if number == 0 else None) for number in range(count)]
    tasks = [asyncio.create_task(page.run()) for page in pages]
    stop = asyncio.Event()
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stop.set)
    await stop.wait()
    for task in tasks:
        task.cancel()
    with open(path, "w", encoding="utf-8") as handle:
        json.dump({"pages": [page.report() for page in pages], "arrivals": arrivals}, handle)


if __name__ == "__main__":
    asyncio.run(main(int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]))
