// DLWAY example: a three-axis accelerometer (MPU-6050 on I2C) printed 50 times a second.
//
// Record a few gestures with the keys 1-9 to label them, then use "Window features" in PrepFlow and
// train a classifier. Output looks like   ms:12340,ax:0.01,ay:-0.98,az:0.12   (units: g).
// Needs no library: it talks to the sensor directly.

#include <Wire.h>

const int MPU = 0x68;
const unsigned long INTERVAL_MS = 20;   // 50 samples per second
unsigned long nextAt = 0;

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.beginTransmission(MPU);
  Wire.write(0x6B);                     // wake the sensor up
  Wire.write(0);
  Wire.endTransmission(true);
}

void loop() {
  unsigned long now = millis();
  if (now < nextAt) return;
  nextAt += INTERVAL_MS;

  Wire.beginTransmission(MPU);
  Wire.write(0x3B);                     // first accelerometer register
  Wire.endTransmission(false);
  Wire.requestFrom(MPU, 6, true);
  int16_t x = Wire.read() << 8 | Wire.read();
  int16_t y = Wire.read() << 8 | Wire.read();
  int16_t z = Wire.read() << 8 | Wire.read();

  // At the default range, 16384 counts are 1 g.
  Serial.print("ms:");  Serial.print(now);
  Serial.print(",ax:"); Serial.print(x / 16384.0, 3);
  Serial.print(",ay:"); Serial.print(y / 16384.0, 3);
  Serial.print(",az:"); Serial.println(z / 16384.0, 3);
}
