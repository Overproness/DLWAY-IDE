// DLWAY example for an ESP32 over Bluetooth Low Energy: sends readings the way a serial port would, through the Nordic UART service.
// In DLWAY choose Bluetooth, "Serial over BLE (Nordic UART)", and pick "DLWAY-ESP32" from the browser's list.   Line:   ms:1234,adc:2048
// Needs the ESP32 boards package in the Arduino IDE (its BLE library is included).

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLE2902.h>

#define SERVICE_UUID "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define RX_UUID      "6e400002-b5a3-f393-e0a9-e50e24dcca9e"  // the computer writes here (answers sent back)
#define TX_UUID      "6e400003-b5a3-f393-e0a9-e50e24dcca9e"  // the board notifies here (readings)

BLECharacteristic *tx;
bool connected = false;

class ServerEvents : public BLEServerCallbacks {
  void onConnect(BLEServer *server) { connected = true; }
  void onDisconnect(BLEServer *server) {
    connected = false;
    server->getAdvertising()->start();  // be findable again
  }
};

class Received : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) {
    // What DLWAY sends back (for example the model's answer) arrives here.
    Serial.print("received: ");
    Serial.println(c->getValue().c_str());
  }
};

void setup() {
  Serial.begin(115200);
  BLEDevice::init("DLWAY-ESP32");
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerEvents());
  BLEService *service = server->createService(SERVICE_UUID);
  tx = service->createCharacteristic(TX_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  tx->addDescriptor(new BLE2902());
  BLECharacteristic *rx = service->createCharacteristic(RX_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  rx->setCallbacks(new Received());
  service->start();
  server->getAdvertising()->addServiceUUID(SERVICE_UUID);
  server->getAdvertising()->start();
}

void loop() {
  if (connected) {
    char line[32];
    int length = snprintf(line, sizeof(line), "ms:%lu,adc:%d\n", millis(), analogRead(34));
    // A notification carries at most 20 bytes unless a larger size was agreed, so send in pieces.
    for (int at = 0; at < length; at += 20) {
      tx->setValue((uint8_t *)line + at, min(20, length - at));
      tx->notify();
    }
  }
  delay(20);  // about 50 readings a second
}
