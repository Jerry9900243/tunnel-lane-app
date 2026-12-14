@echo off
chcp 65001 >nul
REM 用 adb 把「隧道車道」以 Play 商店來源安裝（覆蓋安裝，資料保留），Android Auto 才會顯示
REM 使用方式：把這個檔案放進 platform-tools 資料夾（和 adb.exe 同一層）後雙擊執行
cd /d "%~dp0"
if not exist adb.exe (
  echo [錯誤] 找不到 adb.exe，請把這個檔案放到 platform-tools 資料夾裡再執行。
  pause
  exit /b 1
)
echo 1/3 下載最新版 APK...
curl -L -o tunnel-lane.apk https://github.com/Jerry9900243/tunnel-lane-app/releases/download/latest/tunnel-lane.apk
if errorlevel 1 (
  echo [錯誤] 下載失敗，請確認網路。
  pause
  exit /b 1
)
echo 2/3 檢查手機連線（手機上若跳出「允許 USB 偵錯？」請按允許）...
adb wait-for-device
adb devices
echo 3/3 安裝中（安裝來源設為 Play 商店）...
adb install -r -i com.android.vending tunnel-lane.apk
if errorlevel 1 (
  echo 改用另一種方式安裝...
  adb push tunnel-lane.apk /data/local/tmp/tunnel-lane.apk
  adb shell pm install -r -i com.android.vending /data/local/tmp/tunnel-lane.apk
  adb shell rm /data/local/tmp/tunnel-lane.apk
)
adb shell am force-stop com.google.android.projection.gearhead
echo.
echo 完成！請到手機 Android Auto 設定 → 自訂啟動器，找「隧道車道」。
pause
