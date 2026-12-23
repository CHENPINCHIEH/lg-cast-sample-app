import Foundation
#if canImport(QuartzCore)
import QuartzCore
#endif

/// Monotonic Sender + Receiver 6-metric aggregator.
///
/// Mirrors `MySenderBenchmarkTracker` from `sender/my_chrome_sender.js`:
/// - Sender deltas (Click-to-Connect, End-to-End Click-to-Play) are measured
///   strictly on the local iOS monotonic clock (`CACurrentMediaTime()`).
/// - Receiver deltas (Receiver Boot, Load-to-Play, Initial Buffer, Total Buffer
///   & Rebuffers) are measured on the TV's `performance.now()` clock and synced
///   over `urn:x-cast:com.example.my_lg_logger`.
/// - Timestamps are never subtracted across devices.
public final class MyIosSenderBenchmarkTracker {
    public private(set) var sessionId: String = ""
    public var stage: String = "IDLE"
    public private(set) var launchMode: String = "unknown"

    public private(set) var pickerClickedMonoMs: Double?
    public private(set) var routeSelectedMonoMs: Double?
    public private(set) var sessionConnectedMonoMs: Double?
    public private(set) var firstPlayingMonoMs: Double?

    public private(set) var clickToConnectMs: Int?
    public private(set) var clickToPlayMs: Int?
    public private(set) var receiverBootMs: Int?
    public private(set) var loadToPlayMs: Int?
    public private(set) var initialBufferMs: Int?
    public private(set) var totalBufferMs: Int = 0
    public private(set) var rebufferCount: Int = 0
    public private(set) var bufferingCount: Int = 0
    public private(set) var errorCount: Int = 0

    public private(set) var capabilities = MyDeviceCapabilities()
    public private(set) var userAgent: String = ""
    public private(set) var contentId: String = ""
    public private(set) var entries: [MyLgLogEntry] = []

    private static let isoFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    public init(sessionId: String? = nil) {
        reset(sessionId: sessionId)
    }

    /// Monotonic uptime clock in milliseconds (immune to wall-clock / NTP adjustments).
    public static func currentMonotonicMs() -> Double {
        #if canImport(QuartzCore)
        return CACurrentMediaTime() * 1000.0
        #else
        return ProcessInfo.processInfo.systemUptime * 1000.0
        #endif
    }

    public static func generateRunId(prefix: String) -> String {
        "\(prefix)-\(UUID().uuidString.lowercased())"
    }

    public func reset(sessionId: String? = nil) {
        self.sessionId = sessionId ?? Self.generateRunId(prefix: "lg-ios-sender")
        self.stage = "IDLE"
        self.launchMode = "unknown"
        self.pickerClickedMonoMs = nil
        self.routeSelectedMonoMs = nil
        self.sessionConnectedMonoMs = nil
        self.firstPlayingMonoMs = nil
        self.clickToConnectMs = nil
        self.clickToPlayMs = nil
        self.receiverBootMs = nil
        self.loadToPlayMs = nil
        self.initialBufferMs = nil
        self.totalBufferMs = 0
        self.rebufferCount = 0
        self.bufferingCount = 0
        self.errorCount = 0
        self.capabilities = MyDeviceCapabilities()
        self.userAgent = ""
        self.contentId = ""
        self.entries = []
    }

    public func markPickerClicked(monoNowMs: Double? = nil) {
        pickerClickedMonoMs = monoNowMs ?? Self.currentMonotonicMs()
    }

    public func markRouteSelected(monoNowMs: Double? = nil) {
        routeSelectedMonoMs = monoNowMs ?? Self.currentMonotonicMs()
        sessionConnectedMonoMs = nil
        firstPlayingMonoMs = nil
        clickToConnectMs = nil
        clickToPlayMs = nil
        stage = "SESSION_STARTING"
    }

    @discardableResult
    public func markSessionConnected(monoNowMs: Double? = nil, isWarmResumed: Bool) -> Int? {
        let ts = monoNowMs ?? Self.currentMonotonicMs()
        sessionConnectedMonoMs = ts
        launchMode = isWarmResumed ? "warm" : "cold"
        stage = isWarmResumed ? "SESSION_RESUMED" : "SESSION_STARTED"

        if let startMono = routeSelectedMonoMs ?? pickerClickedMonoMs {
            clickToConnectMs = Int(max(0, (ts - startMono).rounded()))
        }
        return clickToConnectMs
    }

    @discardableResult
    public func markFirstPlaying(monoNowMs: Double? = nil) -> Int? {
        if firstPlayingMonoMs != nil {
            return nil
        }
        let ts = monoNowMs ?? Self.currentMonotonicMs()
        firstPlayingMonoMs = ts
        stage = "PLAYING"

        if let startMono = routeSelectedMonoMs ?? pickerClickedMonoMs ?? sessionConnectedMonoMs {
            clickToPlayMs = Int(max(0, (ts - startMono).rounded()))
        }
        return clickToPlayMs
    }

    public func applyReceiverMetrics(_ payload: MyReceiverMetricsPayload) {
        if let rawSession = payload.sessionId?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawSession.isEmpty,
           rawSession != sessionId {
            // Align prior sender entries in the same run onto the receiver's canonical sessionId
            // so the Dashboard merges Sender + Receiver metrics into one unified session row.
            for idx in entries.indices {
                entries[idx].sessionId = rawSession
            }
            sessionId = rawSession
        }

        if let nextStage = payload.stage, !nextStage.isEmpty {
            stage = nextStage
        }
        if let val = payload.receiverBootMs, val.isFinite, val >= 0 {
            receiverBootMs = Int(val.rounded())
        }
        if let val = payload.loadToPlayMs, val.isFinite, val >= 0 {
            loadToPlayMs = Int(val.rounded())
        }
        if let val = payload.initialBufferMs, val.isFinite, val >= 0 {
            initialBufferMs = Int(val.rounded())
        }
        if let val = payload.totalBufferMs, val.isFinite, val >= 0 {
            totalBufferMs = Int(val.rounded())
        }
        if let val = payload.rebufferCount, val >= 0 {
            rebufferCount = val
        }
        if let val = payload.bufferingCount, val >= 0 {
            bufferingCount = val
        }
        if let val = payload.errorCount, val >= 0 {
            errorCount = val
        }
        if let ua = payload.userAgent, !ua.isEmpty {
            userAgent = ua
        }
        if let cid = payload.contentId, !cid.isEmpty {
            contentId = cid
        }
        if let caps = payload.capabilities {
            if let hdr = caps.isHdrSupported {
                capabilities.isHdrSupported = hdr
            }
            if let dv = caps.isDvSupported {
                capabilities.isDvSupported = dv
            }
        }
    }

    /// Maps a Receiver stage string into a canonical `MyLgEventType` string.
    public static func mapReceiverStageToEventType(_ stage: String?) -> String {
        switch stage {
        case "READY", "TELEMETRY_SYNC":
            return "READY"
        case "LOAD", "BUFFERING", "PLAYING", "MEDIA_FINISHED", "ERROR", "LOAD_ERROR":
            return stage ?? "SYSTEM"
        default:
            return "SYSTEM"
        }
    }

    @discardableResult
    public func recordLogEntry(
        level: MyLgLogLevel = .info,
        tag: String = MyLgIosSenderConstants.senderLogTag,
        eventType: String = "SYSTEM",
        message: String,
        now: Date = Date(),
        userAgent: String? = nil,
        capabilities: MyDeviceCapabilities? = nil,
        clickToConnectMs: Int? = nil,
        receiverBootMs: Int? = nil,
        startupLatencyMs: Int? = nil,
        initialBufferMs: Int? = nil,
        bufferingCount: Int? = nil,
        rebufferCount: Int? = nil,
        totalBufferingDurationMs: Int? = nil,
        clickToPlayMs: Int? = nil,
        detailedErrorCode: Int? = nil,
        errorReason: String? = nil,
        contentId: String? = nil,
        data: [String: MyJsonValue]? = nil
    ) -> MyLgLogEntry {
        let nowMs = Int64((now.timeIntervalSince1970 * 1000.0).rounded())
        let entry = MyLgLogEntry(
            id: Self.generateRunId(prefix: "ios-snd"),
            timestamp: Self.isoFormatter.string(from: now),
            timestampMs: nowMs,
            sessionId: sessionId,
            level: level,
            tag: tag,
            eventType: eventType,
            message: message,
            source: "receiver_live",
            userAgent: userAgent,
            capabilities: (capabilities?.hasAnyValue == true) ? capabilities : nil,
            clickToConnectMs: clickToConnectMs,
            receiverBootMs: receiverBootMs,
            startupLatencyMs: startupLatencyMs,
            initialBufferMs: initialBufferMs,
            bufferingCount: bufferingCount,
            rebufferCount: rebufferCount,
            totalBufferingDurationMs: totalBufferingDurationMs,
            clickToPlayMs: clickToPlayMs,
            detailedErrorCode: detailedErrorCode,
            errorReason: errorReason,
            contentId: contentId,
            data: data
        )
        entries.append(entry)
        return entry
    }

    /// Serializes all captured entries into the `{ "entries": [...] }` JSON envelope
    /// accepted by both `POST /api/logs` and the Dashboard's offline JSON importer.
    public func exportJsonData(prettyPrinted: Bool = true) throws -> Data {
        let encoder = JSONEncoder()
        if prettyPrinted {
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        }
        return try encoder.encode(MySenderExportEnvelope(entries: entries))
    }
}
