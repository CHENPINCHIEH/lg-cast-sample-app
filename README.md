# LG TV Custom Cast Web Receiver, Chrome Web Sender & iOS Sender

A lightweight Google Cast (CAF v3) **Custom Web Receiver**, **Chrome Web Sender**, and native **iOS Sender (SwiftUI)** sample app built for testing playback telemetry, latency, and buffering benchmarks on LG webOS TVs (and other Cast-enabled TVs).

To avoid cross-device clock skew, all latency and buffering deltas are measured locally on each device using monotonic clocks (`performance.now()` on Web/TV, `CACurrentMediaTime()` on iOS) and synced in real time over a custom Cast message namespace (`urn:x-cast:com.example.my_lg_logger`).

## Live Pages (GitHub Pages)

- **Custom Web Receiver:** https://chenpinchieh.github.io/lg-cast-sample-app/
- **Custom Chrome Web Sender:** https://chenpinchieh.github.io/lg-cast-sample-app/sender/
- **Custom iOS Sender (Download & Xcode Guide):** https://chenpinchieh.github.io/lg-cast-sample-app/ios-sender/

## Repository Structure

```text
.
├── index.html                  # Custom Web Receiver (<cast-media-player> + CAF v3 + CastDebugLogger)
├── my_lg_receiver.js           # Receiver playback telemetry, custom namespace handler & HTTPS batching
├── sender/
│   ├── index.html              # Chrome Web Sender UI (Latency & Buffer Benchmark panel)
│   ├── my_chrome_sender.js     # CAF Web Sender controller, monotonic timers, namespace sync & JSON export
│   └── styles.css              # Sender UI styling
└── ios-sender/
    ├── index.html              # GitHub Pages download & Xcode quick-start landing page
    ├── lg-cast-ios-sender.zip  # Pre-packaged Xcode project archive
    ├── README.md               # Detailed iOS Sender setup & testing guide
    ├── MyLgCastIosSender.xcodeproj/ # Xcode 15/16+ project (iOS 16.0+, GoogleCastDynamic via SPM)
    ├── MyLgCastIosSender/      # SwiftUI views, Cast SDK controller, monotonic tracker & Info.plist
    └── MyLgCastIosSenderTests/ # XCTest unit tests for tracker, alignment & validators
```

## Features

### Custom Web Receiver (`/`)
- Built on the CAF v3 Web Receiver SDK (`<cast-media-player>`) with `CastDebugLogger` enabled (custom tag: `MY_LG_LOG`, mirrored to `console.*` and the on-TV debug overlay).
- Detects TV capabilities via `getDeviceCapabilities()` (`IS_HDR_SUPPORTED`, `IS_DV_SUPPORTED`).
- Intercepts `LOAD` requests (returning `LOAD_FAILED` / `INVALID_PARAMS` when media is missing) and tracks `READY`, `LOAD`, `BUFFERING`, `PLAYING`, `PAUSE`, `MEDIA_FINISHED`, `MEDIA_STATUS`, and `ERROR` (`detailedErrorCode`).
- Broadcasts live Receiver metrics to connected senders over `urn:x-cast:com.example.my_lg_logger`.
- Supports optional batched HTTPS telemetry POSTs (`?collectorUrl=https://...`) with built-in mixed-content protection (skips `http://` targets when hosted on `https://`) and silent network-failure degradation so playback is never interrupted.

### Custom Chrome Web Sender (`/sender/`)
- Built on the Google Cast Web Sender SDK (CAF) with zero external build steps.
- Auto-applies the registered Custom Receiver App ID (also supports `?appId=<APP_ID>` query parameter) and supports MP4, HLS, and DASH test streams.
- Displays a live **Latency & Buffer Benchmark** panel combining Sender-side and Receiver-side monotonic metrics, plus a real-time **Captured Benchmark Events** timeline.
- Exports captured runs via **Download Benchmark Log (.json)** for offline analysis.

### Custom iOS Sender (`/ios-sender/`)
- Native **SwiftUI** app (**iOS 16.0+**) integrated with the **Google Cast iOS SDK v4** (`GoogleCastDynamic` via Swift Package Manager) with 1:1 feature parity with the Chrome Web Sender.
- Pre-configured `Info.plist` with `NSLocalNetworkUsageDescription`, `NSBonjourServices` (`_googlecast._tcp`, `_C40D47B3._googlecast._tcp`), and `NSAllowsLocalNetworking` for local discovery and optional LAN collector push.
- Measures Sender-side monotonic deltas via `CACurrentMediaTime()` (`willStart` → `didStart` / `didResumeCastSession` and first `playerState == .playing`), attaches a `GCKGenericChannel` on `urn:x-cast:com.example.my_lg_logger`, and merges Sender + Receiver events under the Receiver's canonical `sessionId`.
- Supports MP4, HLS, and DASH streams, auto-load on connect, native iOS Share Sheet `.json` export (AirDrop / Save to Files), and `XCTest` unit tests (`MyLgCastIosSenderTests`).

## Tracked Metrics (Local Monotonic Clocks)

| Metric | Measured On | Start Trigger | End Trigger | Clock API |
| --- | --- | --- | --- | --- |
| **Click-to-Connect Time** | Sender | Route selected (`SESSION_STARTING` / `willStart`) | Session established (`SESSION_STARTED` / `didStart` / resumed) | `performance.now()` (Web) / `CACurrentMediaTime()` (iOS) |
| **Receiver Boot Time** | Receiver | Receiver navigation start (`0`) | CAF `READY` event | `performance.now()` |
| **Load-to-Play Latency** | Receiver | `LOAD` interceptor triggered | First `PLAYING` event | `performance.now()` |
| **Initial Buffer Time** | Receiver | First startup `BUFFERING` event | Startup buffering end / playback start | `performance.now()` |
| **Total Buffer & Rebuffers** | Receiver | Each `BUFFERING` start | Next `BUFFERING` end or `PLAYING` | `performance.now()` |
| **End-to-End Click-to-Play** | Sender | Route selected (`SESSION_STARTING` / `willStart`) | Sender observes first `PLAYER_STATE_PLAYING` / `.playing` | `performance.now()` (Web) / `CACurrentMediaTime()` (iOS) |

> **Note on Chrome Web Sender Click-to-Connect:** On desktop Chrome, the Cast extension launches the receiver via Media Router before firing `SESSION_STARTING` and `SESSION_STARTED` back-to-back, so Sender-observed Click-to-Connect typically reflects that final handoff (a few milliseconds), whereas the native iOS Sender (`willStart` → `didStart`) captures the full route-selection-to-session connection time.

## Setup & Usage

### 1. Register the Receiver in the Google Cast SDK Developer Console
1. Open the [Google Cast SDK Developer Console](https://cast.google.com/publish).
2. Add a new **Custom Receiver** application and set the Receiver Application URL to your HTTPS-hosted receiver URL (e.g., `https://chenpinchieh.github.io/lg-cast-sample-app/`).
3. If the app is unpublished, register your LG TV's Cast serial number under **Cast Receiver Devices** and reboot the TV.
4. Note the assigned Application ID (e.g., `C40D47B3`).

### 2. Run a Benchmark Session with the Chrome Web Sender
1. Open `https://chenpinchieh.github.io/lg-cast-sample-app/sender/` in desktop Google Chrome on the same network as your LG TV (requires a Secure Context: `https://` or `http://localhost`).
2. Enter your Custom Receiver App ID (or append `?appId=YOUR_APP_ID` to the URL).
3. Keep the default Big Buck Bunny MP4 stream or enter your own HTTP/HTTPS MP4 / HLS / DASH media URL.
4. Click **Connect & Cast to TV** (or the Cast icon in the top-right) and select your LG TV.
5. Watch the 6 metrics populate in **Latency & Buffer Benchmark** and the **Captured Benchmark Events** table.
6. Click **Download Benchmark Log (.json)** to save the session logs locally.

### 3. Run a Benchmark Session with the iOS Sender (Xcode + Physical iPhone/iPad)
1. Download `lg-cast-ios-sender.zip` from `https://chenpinchieh.github.io/lg-cast-sample-app/ios-sender/` (or clone this repository) and open `ios-sender/MyLgCastIosSender.xcodeproj` in **Xcode 15/16+** on macOS.
2. Wait for Swift Package Manager to resolve `https://github.com/googlecast/google-cast-ios-sdk` (`GoogleCastDynamic`).
3. Select the **MyLgCastIosSender** target → **Signing & Capabilities** → choose your Apple ID **Team** (a free Personal Team works) and update the **Bundle Identifier** to a unique value.
4. *(If using a different App ID than `C40D47B3`)* Update `_C40D47B3._googlecast._tcp` in `MyLgCastIosSender/Info.plist` under `NSBonjourServices` to `_<YOUR_APP_ID>._googlecast._tcp`, then enter the App ID in the app and relaunch.
5. Connect a **physical iPhone or iPad** on the **same Wi-Fi network** as your TV, enable iOS **Developer Mode** (*Settings → Privacy & Security → Developer Mode*), select your device, and press **`⌘R`** (if your iOS version is newer than Xcode, uncheck **Debug executable** under *Product → Scheme → Edit Scheme → Run → Info*).
6. Approve the **Local Network** prompt, tap **Connect & Cast**, watch all 6 metrics update live, and tap **Export .json** to share the benchmark log via AirDrop or Files. Press **`⌘U`** in Xcode to run `MyLgCastIosSenderTests`.

## Custom Cast Namespace Commands

The receiver listens for JSON messages on `urn:x-cast:com.example.my_lg_logger` (usable from the Chrome Web Sender, iOS Sender, or the Google Cast Command and Control (CaC) Tool):

| Command | Example Payload | Behavior |
| --- | --- | --- |
| `GET_TELEMETRY` | `{"command":"GET_TELEMETRY"}` | Emits the current telemetry snapshot and sends a `TELEMETRY_SYNC` update to senders. |
| `SET_COLLECTOR_URL` | `{"command":"SET_COLLECTOR_URL","collectorUrl":"https://example.com"}` | Updates the remote HTTPS log collector endpoint (rejects insecure `http://` on HTTPS pages). |
| `EMIT_TEST_ERROR` | `{"command":"EMIT_TEST_ERROR","detailedErrorCode":301,"message":"Test error"}` | Emits a synthetic `ERROR` event for testing error capture. |
| `FLUSH_LOGS` | `{"command":"FLUSH_LOGS"}` | Immediately flushes any buffered receiver telemetry logs. |

## Development Notes

- **Inactivity Timeout:** `receiverOptions.maxInactivity = 3600` in `my_lg_receiver.js` is configured for development and debugging sessions. Lower or remove this value before any production deployment.
- **HTTPS / Transport Safety:** Both the Web Receiver and Chrome Web Sender automatically block telemetry POST requests to `http://` endpoints when loaded over `https://`. On iOS, `Info.plist` enables `NSAllowsLocalNetworking` so public traffic remains HTTPS-enforced by ATS while permitting optional LAN collector push.
