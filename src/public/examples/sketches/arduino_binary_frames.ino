// DLWAY example: send readings as binary frames, which carry several times more samples a second than printed text.
// In DLWAY open "How the readings are read", choose Binary and enter:
//   Fields:  ms:u32, a0:u16, a1:u16
//   Header:  AA 55      Byte order: little-endian      Checksum: Sum of the bytes, over the fields
// Set the baud rate to 115200.

struct __attribute__((packed)) Reading {
  uint32_t ms;
  uint16_t a0;
  uint16_t a1;
};

uint8_t checksum(const uint8_t *p, size_t n) {
  uint8_t c = 0;
  while (n--) c += *p++;
  return c;
}

void sendReading(const Reading &r) {
  const uint8_t header[] = {0xAA, 0x55};
  uint8_t c = checksum((const uint8_t *)&r, sizeof(r));
  Serial.write(header, sizeof(header));
  Serial.write((const uint8_t *)&r, sizeof(r));
  Serial.write(&c, 1);
}

void setup() {
  Serial.begin(115200);
}

void loop() {
  static unsigned long nextAt = 0;
  if (millis() >= nextAt) {
    nextAt += 2;  // 500 readings a second: 11 bytes each
    Reading r = {millis(), (uint16_t)analogRead(A0), (uint16_t)analogRead(A1)};
    sendReading(r);
  }
}
