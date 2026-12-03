// DLWAY example: print one analog reading 100 times a second, in the Arduino Serial Plotter format.
//
// Wire a sensor (a potentiometer, a light sensor, a temperature sensor...) to A0. In DLWAY choose
// Data Hub > Add data > Live stream / device > Set up a recording, USB board, baud rate 115200.
// The line looks like   ms:12340,a0:512   and DLWAY uses the "ms" number as the time of each sample.

const unsigned long INTERVAL_MS = 10;   // 100 samples per second
unsigned long nextAt = 0;

void setup() {
  Serial.begin(115200);
}

void loop() {
  unsigned long now = millis();
  if (now >= nextAt) {
    nextAt += INTERVAL_MS;           // keeps the rate steady even when a loop takes a little longer
    int a0 = analogRead(A0);
    Serial.print("ms:");
    Serial.print(now);
    Serial.print(",a0:");
    Serial.println(a0);
  }
}
