// DLWAY example for an ESP32 board: read GPIO34 (an ADC pin) 200 times a second and print it over USB.
// micros() gives a finer clock than millis(); in DLWAY choose "Board's clock" with the unit microseconds
// (it is also found automatically from the name "micros").   Line:   micros:1234567,adc:2048

const unsigned long INTERVAL_US = 5000;   // 200 samples per second
unsigned long nextAt = 0;

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
}

void loop() {
  unsigned long now = micros();
  if ((long)(now - nextAt) >= 0) {
    nextAt += INTERVAL_US;
    Serial.print("micros:");
    Serial.print(now);
    Serial.print(",adc:");
    Serial.println(analogRead(34));
  }
}
