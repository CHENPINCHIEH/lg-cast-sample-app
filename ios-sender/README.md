# LG TV Custom iOS Cast Sender

Native SwiftUI iOS Sender built with the **Google Cast iOS SDK v4** (`GoogleCastDynamic` via Swift Package Manager) with 1:1 feature parity with the Chrome Web Sender (`sender/`). Designed to benchmark playback performance against the **LG TV Custom Web Receiver** (`receiver/`).

## Features (1:1 Parity with Web Sender)

- **Native Google Cast Discovery & Controls**: Built-in `GCKUICastButton`, **Connect & Cast**, **Load Media** (MP4 / HLS / DASH), **Play / Pause**, **Stop & Disconnect**, and **Auto-load on connect**.
- **6 Monotonic Playback Metrics** (no cross-device clock subtraction):
  - **Sender (`CACurrentMediaTime()`)**: `Click-to-Connect Time`, `End-to-End Click-to-Play`.
  - **Receiver (`performance.now()`, synced over `urn:x-cast:com.example.my_lg_logger`)**: `Receiver Boot Time`, `Load-to-Play Latency`, `Initial Buffer Time`, `Total Buffer & Rebuffers`.
- **Custom Namespace Sync**: Automatically attaches a `GCKGenericChannel` on `urn:x-cast:com.example.my_lg_logger`, sends `{"command":"GET_TELEMETRY"}` on connect, and merges Receiver metrics onto the canonical TV `sessionId`.
- **Dashboard-Compatible Output**:
  - **Export `.json`** via native iOS Share Sheet (AirDrop / Save to Files) producing `{ "entries": [...] }` directly importable by the Metrics Dashboard.
  - **Optional Live Push (`Push Dashboard`)** to a local LAN collector (`http://<mac-lan-ip>:3080/api/logs`) or HTTPS endpoint (`NSAllowsLocalNetworking = YES` keeps public ATS HTTPS enforcement intact).
- **Live Event Timeline**: Reverse-chronological log feed displaying timestamp, `Sender` / `Receiver` origin badge, event type, and details.

## Requirements

- **macOS** with **Xcode 15 or 16+**
- **iOS 16.0+** (minimum deployment target required by Google Cast iOS SDK 4.8.6+)
- **Physical iPhone or iPad** on the **same Wi-Fi subnet** as your Cast TV (mDNS device discovery is unreliable in the iOS Simulator)
- A registered Custom Web Receiver App ID in the [Google Cast SDK Developer Console](https://cast.google.com/publish/) (pre-configured for `C40D47B3`)

## Quick Start in Xcode

1. Open `MyLgCastIosSender.xcodeproj` in Xcode on your Mac.
2. Wait for Xcode to resolve the Swift Package Manager dependency automatically:
   - Repository: `https://github.com/googlecast/google-cast-ios-sdk` (v4.8.6+)
   - Product: `GoogleCastDynamic`
3. Select the **MyLgCastIosSender** target → **Signing & Capabilities**:
   - Choose your Apple Developer **Team** and update the **Bundle Identifier** (e.g., `com.<your-name>.my-lg-cast-ios-sender`) so Xcode can sign the app for your device.
4. *(If using a different Custom Receiver App ID than `C40D47B3`)*:
   - Open `MyLgCastIosSender/Info.plist` and update `_C40D47B3._googlecast._tcp` under `NSBonjourServices` to `_<YOUR_APP_ID>._googlecast._tcp`.
   - Launch the app, enter `<YOUR_APP_ID>` in **Custom Receiver App ID**, press Return, and relaunch the app (Google Cast iOS SDK initializes `GCKCastContext` once per process).
5. Select your physical iPhone/iPad and press **Run (`⌘R`)**.
6. Approve the **Local Network** permission prompt on first launch, tap **Connect & Cast** (or the Cast icon in the top-right bar), select your TV, and watch all 6 metrics populate live.

## Importing Results into the Metrics Dashboard

- **Offline (recommended)**: Tap **Export .json** → AirDrop or save `my-lg-ios-sender-benchmark-<timestamp>.json` to your Mac → upload via the Dashboard's **Import CaC Tool Log** button (or drag-and-drop onto the standalone Dashboard).
- **Live LAN Push**: Enter your running collector URL (e.g., `http://<mac-lan-ip>:3080/api/logs`) in **Dashboard Collector URL** and tap **Push Dashboard** (events also stream automatically as they arrive).

## Running Unit Tests

Press **`⌘U`** in Xcode to run `MyLgCastIosSenderTests` (`MyIosSenderBenchmarkTrackerTests`), which verifies:
- Monotonic Click-to-Connect and End-to-End Click-to-Play computation
- Receiver payload ingestion and canonical `sessionId` alignment across prior Sender entries
- JSON export envelope compatibility with the Metrics Dashboard
- Strict App ID, media URL (`http`/`https`), and collector URL normalization
