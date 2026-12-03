# DLWAY example for a Raspberry Pi Pico running MicroPython: read ADC0 (GP26) 100 times a second.
# Save as main.py on the Pico, plug it into the computer and record it in DLWAY (USB board, 115200 baud).
# Line:   ms:12340,adc:32768
import time
from machine import ADC

adc = ADC(26)
INTERVAL_MS = 10
next_at = time.ticks_ms()

while True:
    now = time.ticks_ms()
    if time.ticks_diff(now, next_at) >= 0:
        next_at = time.ticks_add(next_at, INTERVAL_MS)
        print("ms:%d,adc:%d" % (now, adc.read_u16()))
