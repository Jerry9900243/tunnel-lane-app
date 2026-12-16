# 國道即時車道 App（Android / iOS）

用地圖看**全台國道**每個偵測點的**各車道車速**與**監視器畫面**，並給出**建議行駛車道**；北部隧道（國5 雪山／彭山／石碇／烏塗、國3 福德／木柵／新店／中和）另有專屬面板，專為「走國5去宜蘭」設計。

**獨立運作的手機 App**：App 直接連高公局開放資料，**不需要任何伺服器或電腦開著**，有網路就能用。

## 安裝

每次推送程式碼到 GitHub `main` 分支，GitHub Actions 會自動在雲端打包，並把檔案放到 Releases 的 **latest**：

| 平台 | 檔案 | 安裝方式 |
|---|---|---|
| Android | `tunnel-lane.apk` | 用手機開 Releases 頁面 → 下載 APK → 允許「安裝不明來源應用程式」→ 安裝。新版可以直接覆蓋安裝。 |
| iPhone | `tunnel-lane-unsigned.ipa` | Apple 不允許直接安裝 App Store 以外的檔案，有三種方式，見下方。 |

### iPhone 推薦：網頁 App（加到主畫面）
用 Cloudflare Pages 免費架設，iPhone 用 Safari 打開網址，點「分享」→「加入主畫面」即可，不需要 Apple 簽署。
- Cloudflare → Workers & Pages → Create → Pages → 連接這個 GitHub repo
- Build command：`npm run build`；Build output directory：`dist`
- `functions/` 內的中繼程式會自動部署（代理高公局資料與 CCTV 串流，解決瀏覽器 CORS 問題）
- **🚗 車載模式**：手機版右上角點「車載模式」，語音提醒與螢幕常亮自動開啟，手機變成跟 Android Auto 一樣的車機畫面（車道動畫、環形時速錶、3D 地圖、降速語音提醒、監視器彈出），螢幕保持常亮；手機直放（直向鎖定）會自動轉 90 度。點「📱 手機模式」回一般畫面。
  - iPhone 限制：畫面要開著、停在車載模式才會運作（網頁不能在背景定位）；沒有 YouTube。

### iPhone 原生 App 安裝方式（選用）
1. **免費**：在 Windows 或 Mac 上用 [Sideloadly](https://sideloadly.io) 或 AltStore，以自己的 Apple ID 簽署 IPA 後安裝到 iPhone。限制：每 **7 天**要重新簽署一次。AltStore 可以在同一個 Wi-Fi 下自動續簽。
2. **付費 Apple Developer（US$99／年）**：用 TestFlight 安裝，或上架 App Store。不需要每週重簽。
3. 有 Mac：用 Xcode 打開 `ios/App/App.xcodeproj`，接上 iPhone，按 ▶ 直接安裝（免費帳號一樣是 7 天）。

## 功能
- 🛣 **全台國道**：地圖上依每段平均車速上色；點選任一路段，顯示「前方 5 公里」各車道平均車速與建議車道（一般路段畫成開放道路，隧道畫成隧道）
- 🛤 **省道・快速公路**（台61、台64、台9…）：在 App 的 ⚙ 設定填入 TDX 免費金鑰即可顯示；金鑰只存在手機本機
- 📍 **我的位置**：定位後自動開啟你所在國道路段的前方車道車速
- 匝道偵測器自動排除（只看主線），同一里程的多支偵測器會合併
- 🚦 **全台限速（內建）**：GitHub 每月從開放街圖（© OpenStreetMap 貢獻者，ODbL）整理全台有標限速的道路，存成 `public/limits/`（每 0.1 度一格）內建到 App 與網頁版，查限速不用網路；國道仍以高公局官方路段速限優先。工作摘要會列出各類道路的限速涵蓋率。
- 🧭 **導航（第一版：家 ↔ 公司）**：手機 App ⚙ 設定「導航地點」設好家和公司（用目前位置或在地圖上點選），車機地圖左上角按「🏠 回家／🏢 去公司」。路線由開放街圖的 OSRM（備援 Valhalla）規劃，不考慮即時塞車；上方顯示下一個轉彎與距離、剩餘距離與抵達時間，中文語音提前提醒，偏離路線自動重新規劃，熄火再上車 3 小時內自動接著導航。
- 🚘 **車機地圖（Android Auto）**：改用向量地圖（MapLibre＋OpenFreeMap 的 OpenStreetMap 圖資，免金鑰），路名用手機字型即時繪製，縮放、旋轉、3D 都清楚，轉彎時路名保持正的；「Aa 大字／標準字」切換字級。手機不支援 WebGL 或圖資載不到時，自動改回國土測繪中心點陣地圖（網址加 `?raster` 也可強制使用）。
- 🗺 **地圖**：使用國土測繪中心的臺灣通用電子地圖。隧道依平均車速上色；放大後顯示每支監視器 📷，點一下就彈出即時畫面。
- 📷 **監視器彈窗**：高公局 CCTV 即時串流（失敗時改用快照圖每 3 秒更新），下方附該監視器附近各車道車速。
- 🛣 **寫實隧道車道圖**：3D 透視隧道，車輛依各車道實際平均速度行駛；綠色箭頭標示建議車道。
- 🚗 **去宜蘭行程面板**：依序列出國5 各隧道的建議車道，可切換回台北方向。
- 🔊 **語音播報**：用手機原生語音唸出整趟建議（給乘客或免手持使用）。
- 每 60 秒自動更新；連不到高公局時自動改用示範資料（畫面上會標「示範資料」）。

## 車速等級
| 平均車速 | 等級 |
|---|---|
| ≥ 60 km/h | 🟢 順暢 |
| 40–60 km/h | 🟡 慢速 |
| 20–40 km/h | 🟠 壅塞 |
| < 20 km/h | 🔴 停車場 |

**建議車道** = 隧道內所有車輛偵測器（VD）的車道車速以車流量加權平均後，車速最高的車道；若各車道差距小於 5 km/h，就顯示「維持目前車道」。雪山隧道全程禁止變換車道，App 會提醒你在進隧道前就先換好。

## 資料來源
- 省道・快速公路：交通部 TDX（公路局 VD / CCTV），需要免費會員金鑰（tdx.transportdata.tw → 會員中心 → API 金鑰）
交通部高速公路局「交通資料庫」(tisvcloud) MOTC v2.0 開放資料，不需要 API 金鑰：`VD.xml`（偵測器位置）、`VDLive.xml`（每分鐘各車道車速）、`CCTV.xml`（監視器位置與串流網址）。
App 內使用 Capacitor 原生 HTTP 直接連線，不受瀏覽器 CORS 限制。

## 開發
需要 Node.js 22 以上。

```bash
npm install
```

```bash
npm run dev
```

瀏覽器開發時，透過 Vite 代理連高公局。網址後面加 `?demo=1` 可以強制使用示範資料。

改完程式後同步到原生專案：

```bash
npm run cap:sync
```

## 調整
- 隧道里程範圍與座標都在 `src/data/tunnels.js`。這些是**概略值**，接上即時資料後，建議比對 VD／CCTV 的實際里程再微調。
- 高公局 VD 的 `LaneID` 由 0 開始，0 = 最內側（快車道）。如果發現左右車道顛倒，請修改 `laneName()`（`src/data/freeway.js` 和 `src/main.js` 各一處）。
- Android 簽章檔 `android/app/app-signing.keystore` 存在 repo 裡，讓每次打包的簽章都一樣，新版才能直接覆蓋安裝。這只適合個人自用；若要上架 Google Play，請另外產生金鑰，並改用 GitHub Secrets 保存。

## 檔案結構
```
src/main.js               地圖、行程面板、彈窗、語音
src/tunnel-renderer.js    寫實隧道 Canvas 渲染
src/data/freeway.js       高公局 XML 解析、車道平均、建議車道
src/data/tunnels.js       隧道設定、車速等級
src/data/demo.js          示範資料
android/  ios/            Capacitor 原生專案
.github/workflows/        雲端自動打包 APK / IPA
```

⚠ 駕駛中請勿操作手機。
