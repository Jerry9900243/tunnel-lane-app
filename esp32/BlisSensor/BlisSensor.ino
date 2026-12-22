// Time Master 盲點感應器（ESP32-C3 Super Mini）
// 光耦合器讀後視鏡盲點燈有沒有亮，用藍牙廣播給 App。只看燈，不碰車子的 CAN 網路。
//
//   GPIO4 ← 光耦輸出（燈亮時把 GPIO4 拉到 GND）
//   GPIO5 ← 第二顆光耦（只有「兩側都接這一顆」時用，GPIO4=左、GPIO5=右）
//
// 按一下板子上的 BOOT 鍵切換：左 → 右 → 兩側（板子藍燈閃 1／2／3 下），設定會記住。
// 出廠是「還沒設定」：不會回報任何一側，App 會提示先按 BOOT。
#include <Arduino.h>
#include <BLE.h>
#include <Preferences.h>

static const int PIN_A = 4, PIN_B = 5, PIN_BOOT = 9, PIN_LED = 8;   // LED 低電位亮
static const uint32_t HOLD_MS = 40;        // 夜間調光會快速明滅，40ms 內亮過就算亮
static const uint32_t MIN_ON_MS = 25;      // 車門電腦檢查燈泡的極短脈衝不算
static const uint32_t FLASH_WIN = 1200;    // 這段時間內亮起 2 次以上＝車子在閃燈警告

enum Mode : uint8_t { NONE = 0, LEFT = 1, RIGHT = 2, BOTH = 3 };
static const uint8_t UNKNOWN = 0xFF;

struct Lamp {
  int pin;
  uint32_t lastLow = 0, since = 0, rise1 = 0, rise2 = 0;
  bool seen = false, on = false;
  uint8_t state = 0;                        // 0 沒亮、1 恆亮、2 閃爍
  void poll(uint32_t now) {
    if (digitalRead(pin) == LOW) {
      if (!seen) { seen = true; since = now; }
      lastLow = now;
    } else if (seen && now - lastLow > HOLD_MS) seen = false;
    bool v = seen && lastLow - since >= MIN_ON_MS;
    if (v && !on) { rise2 = rise1; rise1 = now; }
    on = v;
    bool flash = rise2 && rise1 - rise2 < FLASH_WIN && now - rise1 < FLASH_WIN;
    state = flash ? 2 : on ? 1 : 0;
  }
};

static Lamp a{PIN_A}, b{PIN_B};
static Preferences prefs;
static uint8_t mode = NONE, sentL = 0xEE, sentR = 0xEE, sentMode = 0xEE;
static bool advOk = false;
static uint32_t lastTry = 0, blinkAt = 0;

static bool advertise(uint8_t l, uint8_t r) {
  // 0xFFFF＝測試用廠商代碼；'T''M''B'＋版本 1＋模式＋左＋右（0xFF＝這顆不負責這一側）
  uint8_t d[7] = {'T', 'M', 'B', 1, mode, l, r};
  BLEAdvertisementData ad;
  ad.setFlags(BLEAdvFlag::GeneralDisc | BLEAdvFlag::BrEdrNotSupported);
  ad.setManufacturerData(0xFFFF, d, sizeof d);
  ad.setName("TM-BLIS");
  BLEAdvertising adv = BLE.getAdvertising();
  adv.setAdvertisementData(ad);
  adv.setType(BLEAdvType::NonConnectable);  // 只廣播，別人連不進來
  adv.setInterval(30, 40);
  return (bool)adv.start();
}

void setup() {
  pinMode(PIN_A, INPUT_PULLUP);
  pinMode(PIN_B, INPUT_PULLUP);
  pinMode(PIN_BOOT, INPUT_PULLUP);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, HIGH);
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);                 // 沒接電腦時不要卡住
  prefs.begin("blis", false);
  mode = prefs.getUChar("mode", NONE);
  if (mode > BOTH) mode = NONE;
  if (!BLE.begin("TM-BLIS")) { delay(1000); ESP.restart(); }
  enableLoopWDT();                          // 程式卡住就自動重開，不會一直廣播舊狀態
  blinkAt = millis();
}

void loop() {
  static bool btnWas = false;
  static uint32_t btnAt = 0;
  uint32_t now = millis();
  a.poll(now);
  b.poll(now);

  bool btn = digitalRead(PIN_BOOT) == LOW;
  if (btn != btnWas && now - btnAt > 50) {
    btnAt = now; btnWas = btn;
    if (btn) { mode = mode >= BOTH ? LEFT : mode + 1; prefs.putUChar("mode", mode); blinkAt = now; }
  }

  uint8_t l = mode == LEFT || mode == BOTH ? a.state : UNKNOWN;
  uint8_t r = mode == RIGHT ? a.state : mode == BOTH ? b.state : UNKNOWN;
  bool changed = l != sentL || r != sentR || mode != sentMode;
  if (changed || (!advOk && now - lastTry > 200)) {
    lastTry = now;
    sentL = l; sentR = r; sentMode = mode;
    advOk = advertise(l, r);
    Serial.printf("mode=%u L=%d R=%d adv=%s\n", mode, l == UNKNOWN ? -1 : l, r == UNKNOWN ? -1 : r, advOk ? "ok" : "fail");
  }

  // 藍燈：開機和切換後先閃 1／2／3 下，之後跟著盲點燈亮；還沒設定時一直快閃
  uint32_t t = now - blinkAt;
  bool led;
  if (mode == NONE) led = (now / 120) % 2;
  else if (t < mode * 400u) led = t % 400 < 180;
  else led = a.on || (mode == BOTH && b.on);
  digitalWrite(PIN_LED, led ? LOW : HIGH);
  delay(1);
}
