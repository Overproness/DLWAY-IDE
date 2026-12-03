"""Optional bridge for DLWAY: read a serial port on THIS computer and serve every line on ws://localhost:8765.

Use it for a device the browser cannot open itself (one that only speaks Bluetooth serial, a port a browser
refuses, a feed you want to filter first). In DLWAY choose WebSocket as the source and enter ws://localhost:8765.

    pip install pyserial websockets
    python serial_to_websocket.py COM5 115200        (Windows)
    python serial_to_websocket.py /dev/ttyUSB0 115200  (Linux, macOS: /dev/cu.usbserial-...)

Nothing leaves your computer: the page connects to localhost only.
"""
import asyncio
import sys

import serial  # pyserial
import websockets

PORT = sys.argv[1] if len(sys.argv) > 1 else "COM3"
BAUD = int(sys.argv[2]) if len(sys.argv) > 2 else 115200
clients = set()


async def handler(websocket):
    clients.add(websocket)
    try:
        await websocket.wait_closed()
    finally:
        clients.discard(websocket)


async def pump():
    loop = asyncio.get_running_loop()
    with serial.Serial(PORT, BAUD, timeout=0.2) as port:
        print(f"Reading {PORT} at {BAUD} baud. Serving ws://localhost:8765 (Ctrl+C stops).")
        while True:
            line = await loop.run_in_executor(None, port.readline)
            if line:
                websockets.broadcast(clients, line.decode("utf-8", "replace").rstrip("\r\n"))


async def main():
    async with websockets.serve(handler, "localhost", 8765):
        await pump()


asyncio.run(main())
