import Foundation

/// Shared constants matching the LG TV Custom Web Receiver and Chrome Web Sender.
public enum MyLgIosSenderConstants {
    public static let customNamespace = "urn:x-cast:com.example.my_lg_logger"
    public static let defaultAppId = "C40D47B3"
    public static let defaultMediaUrl =
        "https://storage.googleapis.com/cast-integration-test-content/CastVideos/mp4/BigBuckBunny.mp4"
    public static let senderLogTag = "MY_LG_IOS_SENDER"
    public static let receiverLogTag = "MY_LG_LOG"

    public static let appIdStorageKey = "my_lg_ios_sender_app_id"
    public static let mediaUrlStorageKey = "my_lg_ios_sender_media_url"
    public static let contentTypeStorageKey = "my_lg_ios_sender_content_type"
    public static let collectorUrlStorageKey = "my_lg_ios_sender_collector_url"
    public static let autoLoadStorageKey = "my_lg_ios_sender_auto_load"
}

/// Supported stream MIME types matching the Web Sender dropdown.
public enum MyMediaContentType: String, CaseIterable, Identifiable, Codable, Sendable {
    case mp4 = "video/mp4"
    case hls = "application/x-mpegurl"
    case dash = "application/dash+xml"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .mp4:
            return "video/mp4 (MP4)"
        case .hls:
            return "application/x-mpegurl (HLS)"
        case .dash:
            return "application/dash+xml (DASH)"
        }
    }
}

public enum MyLgLogLevel: String, Codable, Sendable {
    case debug = "DEBUG"
    case info = "INFO"
    case warn = "WARN"
    case error = "ERROR"
}

public struct MyDeviceCapabilities: Codable, Equatable, Sendable {
    public var isHdrSupported: Bool?
    public var isDvSupported: Bool?

    public init(isHdrSupported: Bool? = nil, isDvSupported: Bool? = nil) {
        self.isHdrSupported = isHdrSupported
        self.isDvSupported = isDvSupported
    }

    public var hasAnyValue: Bool {
        isHdrSupported != nil || isDvSupported != nil
    }
}

/// Type-safe JSON value wrapper for the optional `data` field of `MyLgLogEntry`.
public enum MyJsonValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([MyJsonValue])
    case object([String: MyJsonValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let boolVal = try? container.decode(Bool.self) {
            self = .bool(boolVal)
        } else if let doubleVal = try? container.decode(Double.self) {
            self = .number(doubleVal)
        } else if let stringVal = try? container.decode(String.self) {
            self = .string(stringVal)
        } else if let arrayVal = try? container.decode([MyJsonValue].self) {
            self = .array(arrayVal)
        } else if let dictVal = try? container.decode([String: MyJsonValue].self) {
            self = .object(dictVal)
        } else {
            self = .null
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value):
            try container.encode(value)
        case .number(let value):
            try container.encode(value)
        case .bool(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        case .null:
            try container.encodeNil()
        }
    }
}

/// Custom namespace payload broadcast by `receiver/my_lg_receiver.js`
/// over `urn:x-cast:com.example.my_lg_logger`.
public struct MyReceiverMetricsPayload: Codable, Equatable, Sendable {
    public var type: String?
    public var stage: String?
    public var sessionId: String?
    public var userAgent: String?
    public var capabilities: MyDeviceCapabilities?
    public var contentId: String?
    public var receiverBootMs: Double?
    public var loadToPlayMs: Double?
    public var initialBufferMs: Double?
    public var totalBufferMs: Double?
    public var rebufferCount: Int?
    public var bufferingCount: Int?
    public var errorCount: Int?
    public var detailedErrorCode: Int?
    public var errorReason: String?
    public var message: String?

    public init(
        type: String? = nil,
        stage: String? = nil,
        sessionId: String? = nil,
        userAgent: String? = nil,
        capabilities: MyDeviceCapabilities? = nil,
        contentId: String? = nil,
        receiverBootMs: Double? = nil,
        loadToPlayMs: Double? = nil,
        initialBufferMs: Double? = nil,
        totalBufferMs: Double? = nil,
        rebufferCount: Int? = nil,
        bufferingCount: Int? = nil,
        errorCount: Int? = nil,
        detailedErrorCode: Int? = nil,
        errorReason: String? = nil,
        message: String? = nil
    ) {
        self.type = type
        self.stage = stage
        self.sessionId = sessionId
        self.userAgent = userAgent
        self.capabilities = capabilities
        self.contentId = contentId
        self.receiverBootMs = receiverBootMs
        self.loadToPlayMs = loadToPlayMs
        self.initialBufferMs = initialBufferMs
        self.totalBufferMs = totalBufferMs
        self.rebufferCount = rebufferCount
        self.bufferingCount = bufferingCount
        self.errorCount = errorCount
        self.detailedErrorCode = detailedErrorCode
        self.errorReason = errorReason
        self.message = message
    }
}

/// Schema-compatible log record accepted by Dashboard `POST /api/logs` and offline JSON import.
public struct MyLgLogEntry: Codable, Identifiable, Equatable, Sendable {
    public var id: String
    public var timestamp: String
    public var timestampMs: Int64
    public var sessionId: String
    public var level: MyLgLogLevel
    public var tag: String
    public var eventType: String
    public var message: String
    public var source: String

    public var userAgent: String?
    public var capabilities: MyDeviceCapabilities?
    public var clickToConnectMs: Int?
    public var receiverBootMs: Int?
    public var startupLatencyMs: Int?
    public var initialBufferMs: Int?
    public var bufferingCount: Int?
    public var rebufferCount: Int?
    public var totalBufferingDurationMs: Int?
    public var clickToPlayMs: Int?
    public var detailedErrorCode: Int?
    public var errorReason: String?
    public var contentId: String?
    public var data: [String: MyJsonValue]?

    public var isFromReceiver: Bool {
        tag == MyLgIosSenderConstants.receiverLogTag
    }
}

/// Wire envelope accepted by `POST /api/logs` and Dashboard offline JSON import.
public struct MySenderExportEnvelope: Codable, Equatable, Sendable {
    public var entries: [MyLgLogEntry]

    public init(entries: [MyLgLogEntry]) {
        self.entries = entries
    }
}

public struct MyCollectorUrlCheckResult: Equatable, Sendable {
    public let allowed: Bool
    public let endpointUrl: URL?
    public let reason: String
}

/// Strict URL & App ID validation matching Web Sender security invariants.
public enum MyIosSenderValidator {
    /// Validates a Cast Application ID (6-16 uppercase hexadecimal characters).
    public static func normalizeAppId(_ raw: String) -> String? {
        let candidate = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard candidate.count >= 6, candidate.count <= 16 else { return nil }
        let hexSet = CharacterSet(charactersIn: "0123456789ABCDEF")
        guard candidate.unicodeScalars.allSatisfy({ hexSet.contains($0) }) else {
            return nil
        }
        return candidate
    }

    /// Validates media URLs strictly to `http` or `https` with a valid host.
    public static func validateHttpUrl(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = components.host, !host.isEmpty,
              let url = components.url else {
            return nil
        }
        return url
    }

    /// Validates optional Dashboard collector URL and normalizes its `/api/logs` path.
    public static func checkCollectorUrl(_ raw: String) -> MyCollectorUrlCheckResult {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return MyCollectorUrlCheckResult(
                allowed: false,
                endpointUrl: nil,
                reason: "Collector URL is empty; use Export Benchmark Log (.json) to import into Dashboard."
            )
        }
        guard var components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              let host = components.host, !host.isEmpty else {
            return MyCollectorUrlCheckResult(
                allowed: false,
                endpointUrl: nil,
                reason: "Invalid collector URL format."
            )
        }
        guard scheme == "https" || scheme == "http" else {
            return MyCollectorUrlCheckResult(
                allowed: false,
                endpointUrl: nil,
                reason: "Only http:// or https:// collector URLs are supported."
            )
        }

        var path = components.path
        while path.hasSuffix("/") {
            path.removeLast()
        }
        if !path.hasSuffix("/api/logs") {
            path += "/api/logs"
        }
        components.path = path
        components.query = nil
        components.fragment = nil

        guard let endpoint = components.url else {
            return MyCollectorUrlCheckResult(
                allowed: false,
                endpointUrl: nil,
                reason: "Could not normalize collector URL."
            )
        }
        return MyCollectorUrlCheckResult(
            allowed: true,
            endpointUrl: endpoint,
            reason: "OK"
        )
    }
}
