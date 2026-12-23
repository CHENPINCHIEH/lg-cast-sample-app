import Foundation
import GoogleCast
import SwiftUI

public enum MyStatusPillTone: Sendable {
    case ok
    case warn
    case error
    case neutral
}

public enum MyToastTone: Sendable {
    case info
    case warn
    case error
}

/// Central Cast SDK session, custom channel, remote media, collector push,
/// and 6-metric benchmark coordinator for the iOS Sender.
@MainActor
public final class MyLgCastSessionController: NSObject, ObservableObject {
    public static let shared = MyLgCastSessionController()

    // MARK: - Published UI State (mirrors Web Sender)

    @Published public var appIdInput: String
    @Published public private(set) var activeSdkAppId: String
    @Published public var mediaUrlInput: String
    @Published public var selectedContentType: MyMediaContentType
    @Published public var collectorUrlInput: String
    @Published public var autoLoadOnConnect: Bool

    @Published public private(set) var sdkStatusText: String = "Initializing Cast SDK..."
    @Published public private(set) var sdkStatusTone: MyStatusPillTone = .warn
    @Published public private(set) var sessionStatusText: String = "No Session"
    @Published public private(set) var sessionStatusTone: MyStatusPillTone = .neutral
    @Published public private(set) var isSessionConnected: Bool = false
    @Published public private(set) var isPlayingRemoteMedia: Bool = false

    @Published public private(set) var sessionId: String = ""
    @Published public private(set) var stage: String = "IDLE"
    @Published public private(set) var clickToConnectMs: Int?
    @Published public private(set) var receiverBootMs: Int?
    @Published public private(set) var loadToPlayMs: Int?
    @Published public private(set) var initialBufferMs: Int?
    @Published public private(set) var totalBufferMs: Int = 0
    @Published public private(set) var rebufferCount: Int = 0
    @Published public private(set) var bufferingCount: Int = 0
    @Published public private(set) var clickToPlayMs: Int?
    @Published public private(set) var entries: [MyLgLogEntry] = []

    @Published public private(set) var toastMessage: String?
    @Published public private(set) var toastTone: MyToastTone = .info
    @Published public var exportedFileUrl: URL?

    public var appIdRequiresRestart: Bool {
        guard let normalized = MyIosSenderValidator.normalizeAppId(appIdInput) else {
            return false
        }
        return normalized != activeSdkAppId
    }

    // MARK: - Internal State

    private let tracker = MyIosSenderBenchmarkTracker()
    private let defaults: UserDefaults
    private var isSdkWired = false
    private var attachedSession: GCKCastSession?
    private var customChannel: GCKGenericChannel?
    private var hasSentTelemetryRequestForSession = false
    private var activeLoadRequest: GCKRequest?
    private var toastDismissTask: Task<Void, Never>?
    private var castStateObserver: NSObjectProtocol?

    private override init() {
        let defaults = UserDefaults.standard
        self.defaults = defaults

        let storedAppId = defaults.string(forKey: MyLgIosSenderConstants.appIdStorageKey) ?? ""
        let resolvedAppId =
            MyIosSenderValidator.normalizeAppId(storedAppId) ?? MyLgIosSenderConstants.defaultAppId

        let storedMedia = defaults.string(forKey: MyLgIosSenderConstants.mediaUrlStorageKey)
        let resolvedMedia =
            (storedMedia?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? storedMedia!
            : MyLgIosSenderConstants.defaultMediaUrl

        let storedType = defaults.string(forKey: MyLgIosSenderConstants.contentTypeStorageKey)
        let resolvedType =
            storedType.flatMap(MyMediaContentType.init(rawValue:)) ?? .mp4

        let storedCollector =
            defaults.string(forKey: MyLgIosSenderConstants.collectorUrlStorageKey) ?? ""

        let hasAutoLoadPref = defaults.object(forKey: MyLgIosSenderConstants.autoLoadStorageKey) != nil
        let resolvedAutoLoad = hasAutoLoadPref
            ? defaults.bool(forKey: MyLgIosSenderConstants.autoLoadStorageKey)
            : true

        self.appIdInput = resolvedAppId
        self.activeSdkAppId = resolvedAppId
        self.mediaUrlInput = resolvedMedia
        self.selectedContentType = resolvedType
        self.collectorUrlInput = storedCollector
        self.autoLoadOnConnect = resolvedAutoLoad

        super.init()
        syncPublishedMetricsFromTracker()
    }

    deinit {
        if let observer = castStateObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    // MARK: - Cast SDK Bootstrap

    /// Initializes `GCKCastContext` once at app launch using the persisted Custom Receiver App ID.
    public func initializeCastSdkIfNeeded() {
        if !GCKCastContext.isSharedInstanceInitialized() {
            let criteria = GCKDiscoveryCriteria(applicationID: activeSdkAppId)
            let options = GCKCastOptions(discoveryCriteria: criteria)
            options.physicalVolumeButtonsWillControlDeviceVolume = true
            options.stopReceiverApplicationWhenEndingSession = true
            // Start LAN mDNS discovery immediately so both GCKUICastButton and
            // "Connect & Cast to TV" can present available Cast TVs right away.
            options.startDiscoveryAfterFirstTapOnCastButton = false
            GCKCastContext.setSharedInstanceWith(options)
        }

        guard !isSdkWired else { return }
        isSdkWired = true

        let castContext = GCKCastContext.sharedInstance()
        castContext.sessionManager.add(self)

        castStateObserver = NotificationCenter.default.addObserver(
            forName: NSNotification.Name.gckCastStateDidChange,
            object: castContext,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshCastSdkState()
            }
        }

        refreshCastSdkState()

        if let existingSession = castContext.sessionManager.currentCastSession,
           existingSession.connectionState == .connected {
            attachToCastSession(existingSession)
            let deviceName = existingSession.device.friendlyName ?? "Cast Device"
            sessionStatusText = "Connected: \(deviceName)"
            sessionStatusTone = .ok
            isSessionConnected = true
        }
    }

    private func refreshCastSdkState() {
        guard GCKCastContext.isSharedInstanceInitialized() else {
            sdkStatusText = "Cast SDK Unavailable"
            sdkStatusTone = .error
            return
        }
        switch GCKCastContext.sharedInstance().castState {
        case .noDevicesAvailable:
            sdkStatusText = "Cast SDK Ready (No TVs)"
            sdkStatusTone = .warn
        case .notConnected:
            sdkStatusText = "Cast SDK Ready"
            sdkStatusTone = .ok
        case .connecting:
            sdkStatusText = "Cast SDK Ready"
            sdkStatusTone = .ok
        case .connected:
            sdkStatusText = "Cast SDK Ready"
            sdkStatusTone = .ok
        @unknown default:
            sdkStatusText = "Cast SDK Ready"
            sdkStatusTone = .ok
        }
    }

    // MARK: - User Configuration Persistence

    public func persistAppIdIfValid() {
        let trimmed = appIdInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard let normalized = MyIosSenderValidator.normalizeAppId(trimmed) else {
            showToast(
                "App ID should be an uppercase hex Cast Application ID (e.g. C40D47B3).",
                tone: .error
            )
            return
        }
        appIdInput = normalized
        defaults.set(normalized, forKey: MyLgIosSenderConstants.appIdStorageKey)
        if normalized != activeSdkAppId {
            showToast(
                "Saved App ID \(normalized). Relaunch the app so Google Cast SDK applies it.",
                tone: .warn
            )
        }
    }

    public func persistMediaSettings() {
        defaults.set(mediaUrlInput.trimmingCharacters(in: .whitespacesAndNewlines),
                     forKey: MyLgIosSenderConstants.mediaUrlStorageKey)
        defaults.set(selectedContentType.rawValue,
                     forKey: MyLgIosSenderConstants.contentTypeStorageKey)
        defaults.set(autoLoadOnConnect,
                     forKey: MyLgIosSenderConstants.autoLoadStorageKey)
    }

    public func persistCollectorUrl() {
        defaults.set(collectorUrlInput.trimmingCharacters(in: .whitespacesAndNewlines),
                     forKey: MyLgIosSenderConstants.collectorUrlStorageKey)
    }

    // MARK: - User Actions (1-to-1 with Web Sender)

    public func markCastButtonTapped() {
        initializeCastSdkIfNeeded()
        persistAppIdIfValid()
        tracker.markPickerClicked(monoNowMs: MyIosSenderBenchmarkTracker.currentMonotonicMs())
    }

    public func presentCastPicker() {
        markCastButtonTapped()
        GCKCastContext.sharedInstance().presentCastDialog()
    }

    public func loadConfiguredMedia() {
        guard GCKCastContext.isSharedInstanceInitialized(),
              let castSession = GCKCastContext.sharedInstance().sessionManager.currentCastSession,
              let remoteMediaClient = castSession.remoteMediaClient else {
            showToast("Connect to a Cast TV first before loading media.", tone: .warn)
            return
        }

        guard let mediaUrl = MyIosSenderValidator.validateHttpUrl(mediaUrlInput) else {
            showToast("Please enter a valid http:// or https:// media URL.", tone: .error)
            return
        }

        persistMediaSettings()

        let mediaInfoBuilder = GCKMediaInformationBuilder(contentURL: mediaUrl)
        mediaInfoBuilder.contentID = mediaUrl.absoluteString
        mediaInfoBuilder.streamType = .buffered
        mediaInfoBuilder.contentType = selectedContentType.rawValue
        let mediaInfo = mediaInfoBuilder.build()

        let loadRequestBuilder = GCKMediaLoadRequestDataBuilder()
        loadRequestBuilder.mediaInformation = mediaInfo
        loadRequestBuilder.autoplay = NSNumber(value: true)
        let loadRequestData = loadRequestBuilder.build()

        recordAndPush(
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "SYSTEM",
            message: "Sender dispatched LOAD request for \(mediaUrl.absoluteString)",
            contentId: mediaUrl.absoluteString,
            data: [
                "senderStage": .string("MEDIA_LOAD_SENT"),
                "contentType": .string(selectedContentType.rawValue),
                "platform": .string("iOS"),
            ]
        )

        let request = remoteMediaClient.loadMedia(with: loadRequestData)
        request.delegate = self
        activeLoadRequest = request
    }

    public func togglePlayPause() {
        guard GCKCastContext.isSharedInstanceInitialized(),
              let remoteMediaClient = GCKCastContext.sharedInstance().sessionManager.currentCastSession?.remoteMediaClient,
              let status = remoteMediaClient.mediaStatus else {
            showToast("No active Cast media session to play/pause.", tone: .warn)
            return
        }

        if status.playerState == .playing || status.playerState == .buffering {
            remoteMediaClient.pause()
        } else {
            remoteMediaClient.play()
        }
    }

    public func stopAndDisconnect() {
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let sessionManager = GCKCastContext.sharedInstance().sessionManager
        if sessionManager.hasConnectedCastSession() || sessionManager.currentCastSession != nil {
            sessionManager.endSessionAndStopCasting(true)
        } else {
            showToast("No active Cast session to disconnect.", tone: .info)
        }
    }

    public func pushAllEntriesToDashboard() {
        persistCollectorUrl()
        pushEntriesToCollector(tracker.entries, showFeedback: true)
    }

    public func exportBenchmarkLogFile() {
        guard !tracker.entries.isEmpty else {
            showToast("No benchmark events captured yet to export.", tone: .warn)
            return
        }
        do {
            let data = try tracker.exportJsonData(prettyPrinted: true)
            let epochMs = Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
            let fileName = "my-lg-ios-sender-benchmark-\(epochMs).json"
            let fileUrl = FileManager.default.temporaryDirectory.appendingPathComponent(fileName)
            try data.write(to: fileUrl, options: [.atomic])
            exportedFileUrl = fileUrl
            showToast(
                "Prepared \(tracker.entries.count) events. Share/AirDrop to Mac and import in Dashboard.",
                tone: .info
            )
        } catch {
            showToast("Failed to export benchmark JSON: \(error.localizedDescription)", tone: .error)
        }
    }

    public func resetRun() {
        tracker.reset()
        syncPublishedMetricsFromTracker()
        showToast("Reset benchmark run timers and event buffer.", tone: .info)
    }

    public func showToast(_ message: String, tone: MyToastTone = .info) {
        toastMessage = message
        toastTone = tone
        toastDismissTask?.cancel()
        toastDismissTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled else { return }
            self?.toastMessage = nil
        }
    }

    // MARK: - Session & Channel Wiring

    private func attachToCastSession(_ castSession: GCKCastSession) {
        if attachedSession === castSession {
            return
        }
        detachFromCurrentSession()
        attachedSession = castSession
        hasSentTelemetryRequestForSession = false

        castSession.remoteMediaClient?.add(self)

        let channel = GCKGenericChannel(namespace: MyLgIosSenderConstants.customNamespace)
        channel.delegate = self
        customChannel = channel
        _ = castSession.add(channel)

        if channel.isConnected && channel.isWritable {
            sendGetTelemetryIfNeeded(on: channel)
        }
    }

    private func detachFromCurrentSession() {
        if let session = attachedSession {
            session.remoteMediaClient?.remove(self)
            if let channel = customChannel {
                _ = session.remove(channel)
            }
        }
        attachedSession = nil
        customChannel = nil
        hasSentTelemetryRequestForSession = false
        isPlayingRemoteMedia = false
    }

    private func sendGetTelemetryIfNeeded(on channel: GCKCastChannel) {
        guard !hasSentTelemetryRequestForSession, channel.isConnected, channel.isWritable else {
            return
        }
        hasSentTelemetryRequestForSession = true
        var sendError: GCKError?
        _ = channel.sendTextMessage(#"{"command":"GET_TELEMETRY"}"#, error: &sendError)
        // Safe no-op if receiver does not expose the custom namespace (e.g., Default Media Receiver).
    }

    // MARK: - Telemetry Recording & Collector Push

    @discardableResult
    private func recordAndPush(
        level: MyLgLogLevel = .info,
        tag: String,
        eventType: String,
        message: String,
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
        let entry = tracker.recordLogEntry(
            level: level,
            tag: tag,
            eventType: eventType,
            message: message,
            userAgent: userAgent,
            capabilities: capabilities,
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
        syncPublishedMetricsFromTracker()
        pushEntriesToCollector([entry], showFeedback: false)
        return entry
    }

    private func syncPublishedMetricsFromTracker() {
        sessionId = tracker.sessionId
        stage = tracker.stage
        clickToConnectMs = tracker.clickToConnectMs
        receiverBootMs = tracker.receiverBootMs
        loadToPlayMs = tracker.loadToPlayMs
        initialBufferMs = tracker.initialBufferMs
        totalBufferMs = tracker.totalBufferMs
        rebufferCount = tracker.rebufferCount
        bufferingCount = tracker.bufferingCount
        clickToPlayMs = tracker.clickToPlayMs
        entries = tracker.entries
    }

    private func pushEntriesToCollector(_ entriesToSend: [MyLgLogEntry], showFeedback: Bool) {
        guard !entriesToSend.isEmpty else {
            if showFeedback {
                showToast("No benchmark events captured yet.", tone: .warn)
            }
            return
        }

        let guardResult = MyIosSenderValidator.checkCollectorUrl(collectorUrlInput)
        guard guardResult.allowed, let endpointUrl = guardResult.endpointUrl else {
            if showFeedback {
                showToast(guardResult.reason, tone: .info)
            }
            return
        }

        let payloadData: Data
        do {
            payloadData = try JSONEncoder().encode(MySenderExportEnvelope(entries: entriesToSend))
        } catch {
            if showFeedback {
                showToast("Failed to encode telemetry payload.", tone: .error)
            }
            return
        }

        var request = URLRequest(url: endpointUrl)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 8
        request.httpBody = payloadData

        Task { [weak self] in
            do {
                let (_, response) = try await URLSession.shared.data(for: request)
                let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard (200...299).contains(statusCode) else {
                    throw NSError(
                        domain: "MyLgCollector",
                        code: statusCode,
                        userInfo: [NSLocalizedDescriptionKey: "HTTP \(statusCode)"]
                    )
                }
                if showFeedback {
                    await MainActor.run {
                        self?.showToast(
                            "Pushed \(entriesToSend.count) benchmark events to Dashboard.",
                            tone: .info
                        )
                    }
                }
            } catch {
                if showFeedback {
                    await MainActor.run {
                        self?.showToast(
                            "Could not reach Dashboard collector (\(error.localizedDescription)). Use Export Benchmark Log (.json) instead.",
                            tone: .warn
                        )
                    }
                }
            }
        }
    }

    // MARK: - Receiver Custom Namespace Message Handling

    private func handleReceiverNamespaceMessage(_ rawMessage: String) {
        guard let messageData = rawMessage.data(using: .utf8),
              let payload = try? JSONDecoder().decode(MyReceiverMetricsPayload.self, from: messageData)
        else {
            return
        }

        tracker.applyReceiverMetrics(payload)

        let rawStage = payload.stage ?? "SYSTEM"
        let eventType = MyIosSenderBenchmarkTracker.mapReceiverStageToEventType(rawStage)

        var detailParts: [String] = []
        if let boot = tracker.receiverBootMs { detailParts.append("boot=\(boot)ms") }
        if let loadPlay = tracker.loadToPlayMs { detailParts.append("loadToPlay=\(loadPlay)ms") }
        if let initBuf = tracker.initialBufferMs { detailParts.append("initBuf=\(initBuf)ms") }
        detailParts.append("totBuf=\(tracker.totalBufferMs)ms")
        detailParts.append("rebuffers=\(tracker.rebufferCount)")

        let messageText: String
        if let explicitMsg = payload.message, !explicitMsg.isEmpty {
            messageText = explicitMsg
        } else {
            messageText = "Receiver \(rawStage) (\(detailParts.joined(separator: ", ")))"
        }

        var extraData: [String: MyJsonValue] = [
            "stage": .string(rawStage),
            "platform": .string("iOS"),
        ]
        if let payloadType = payload.type {
            extraData["type"] = .string(payloadType)
        }
        if let code = payload.detailedErrorCode {
            extraData["detailedErrorCode"] = .number(Double(code))
        }
        if let reason = payload.errorReason {
            extraData["errorReason"] = .string(reason)
        }

        recordAndPush(
            level: (eventType == "ERROR" || eventType == "LOAD_ERROR") ? .error : .info,
            tag: MyLgIosSenderConstants.receiverLogTag,
            eventType: eventType,
            message: messageText,
            userAgent: tracker.userAgent.isEmpty ? nil : tracker.userAgent,
            capabilities: tracker.capabilities.hasAnyValue ? tracker.capabilities : nil,
            receiverBootMs: tracker.receiverBootMs,
            startupLatencyMs: tracker.loadToPlayMs,
            initialBufferMs: tracker.initialBufferMs,
            bufferingCount: tracker.bufferingCount,
            rebufferCount: tracker.rebufferCount,
            totalBufferingDurationMs: tracker.totalBufferMs,
            detailedErrorCode: payload.detailedErrorCode,
            errorReason: payload.errorReason,
            contentId: tracker.contentId.isEmpty ? nil : tracker.contentId,
            data: extraData
        )
    }

    // MARK: - Main-Actor Dispatch Helper

    private nonisolated func runOnMainActor(_ work: @escaping @MainActor (MyLgCastSessionController) -> Void) {
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                work(self)
            }
        } else {
            Task { @MainActor [weak self] in
                guard let self else { return }
                work(self)
            }
        }
    }

    // MARK: - Session Event Handlers

    private func handleWillStartSession(monoNowMs: Double) {
        tracker.reset()
        tracker.markRouteSelected(monoNowMs: monoNowMs)
        sessionStatusText = "Connecting..."
        sessionStatusTone = .warn
        isSessionConnected = false

        recordAndPush(
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "SYSTEM",
            message: "Route selected (SESSION_STARTING) for App ID \(activeSdkAppId)",
            data: [
                "senderStage": .string("SESSION_STARTING"),
                "appId": .string(activeSdkAppId),
                "platform": .string("iOS"),
            ]
        )
    }

    private func handleSessionConnected(_ session: GCKCastSession, monoNowMs: Double, isWarmResumed: Bool) {
        let connectMs = tracker.markSessionConnected(monoNowMs: monoNowMs, isWarmResumed: isWarmResumed)
        let deviceName = session.device.friendlyName ?? "Cast Device"
        sessionStatusText = "Connected: \(deviceName)"
        sessionStatusTone = .ok
        isSessionConnected = true

        attachToCastSession(session)

        let connectLabel = connectMs.map { "\($0) ms" } ?? "--"
        let launchModeText = isWarmResumed ? "warm" : "cold"
        let stageName = isWarmResumed ? "SESSION_RESUMED" : "SESSION_STARTED"

        recordAndPush(
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "SYSTEM",
            message: "Cast session connected to \(deviceName) (\(launchModeText), Click-to-Connect: \(connectLabel))",
            clickToConnectMs: connectMs,
            data: [
                "senderStage": .string(stageName),
                "launchMode": .string(launchModeText),
                "deviceName": .string(deviceName),
                "appId": .string(activeSdkAppId),
                "platform": .string("iOS"),
            ]
        )

        if autoLoadOnConnect {
            loadConfiguredMedia()
        }
    }

    private func handleSessionStartFailed(error: Error) {
        detachFromCurrentSession()
        sessionStatusText = "Start Failed"
        sessionStatusTone = .error
        isSessionConnected = false

        recordAndPush(
            level: .error,
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "ERROR",
            message: "Session start failed: \(error.localizedDescription)",
            detailedErrorCode: 900,
            errorReason: "SESSION_START_FAILED",
            data: [
                "senderStage": .string("SESSION_START_FAILED"),
                "platform": .string("iOS"),
            ]
        )
        showToast("Cast session start failed: \(error.localizedDescription)", tone: .error)
    }

    private func handleSessionEnded(error: Error?) {
        detachFromCurrentSession()
        sessionStatusText = "Disconnected"
        sessionStatusTone = .neutral
        isSessionConnected = false
        tracker.stage = "SESSION_ENDED"

        let suffix = error.map { " (\($0.localizedDescription))" } ?? ""
        recordAndPush(
            level: error == nil ? .info : .warn,
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "SYSTEM",
            message: "Cast session ended\(suffix)",
            data: [
                "senderStage": .string("SESSION_ENDED"),
                "platform": .string("iOS"),
            ]
        )
    }

    private func handleMediaStatusUpdate(_ mediaStatus: GCKMediaStatus?, monoNowMs: Double) {
        let playerState = mediaStatus?.playerState ?? .unknown
        isPlayingRemoteMedia = (playerState == .playing || playerState == .buffering)

        if playerState == .playing {
            if let clickToPlay = tracker.markFirstPlaying(monoNowMs: monoNowMs) {
                recordAndPush(
                    tag: MyLgIosSenderConstants.senderLogTag,
                    eventType: "SYSTEM",
                    message: "Sender observed first PLAYER_STATE_PLAYING (End-to-End Click-to-Play: \(clickToPlay) ms)",
                    clickToConnectMs: tracker.clickToConnectMs,
                    clickToPlayMs: clickToPlay,
                    data: [
                        "senderStage": .string("PLAYBACK_STARTED"),
                        "playerState": .string("PLAYING"),
                        "launchMode": .string(tracker.launchMode),
                        "platform": .string("iOS"),
                    ]
                )
            }
        }
    }
}

// MARK: - GCKSessionManagerListener

extension MyLgCastSessionController: GCKSessionManagerListener {
    public nonisolated func sessionManager(
        _ sessionManager: GCKSessionManager,
        willStart session: GCKCastSession
    ) {
        let monoMs = MyIosSenderBenchmarkTracker.currentMonotonicMs()
        runOnMainActor { controller in
            controller.handleWillStartSession(monoNowMs: monoMs)
        }
    }

    public nonisolated func sessionManager(
        _ sessionManager: GCKSessionManager,
        didStart session: GCKCastSession
    ) {
        let monoMs = MyIosSenderBenchmarkTracker.currentMonotonicMs()
        runOnMainActor { controller in
            controller.handleSessionConnected(session, monoNowMs: monoMs, isWarmResumed: false)
        }
    }

    public nonisolated func sessionManager(
        _ sessionManager: GCKSessionManager,
        didResumeCastSession session: GCKCastSession
    ) {
        let monoMs = MyIosSenderBenchmarkTracker.currentMonotonicMs()
        runOnMainActor { controller in
            controller.handleSessionConnected(session, monoNowMs: monoMs, isWarmResumed: true)
        }
    }

    public nonisolated func sessionManager(
        _ sessionManager: GCKSessionManager,
        didFailToStart session: GCKCastSession,
        withError error: Error
    ) {
        runOnMainActor { controller in
            controller.handleSessionStartFailed(error: error)
        }
    }

    public nonisolated func sessionManager(
        _ sessionManager: GCKSessionManager,
        didEnd session: GCKCastSession,
        withError error: Error?
    ) {
        runOnMainActor { controller in
            controller.handleSessionEnded(error: error)
        }
    }

    public nonisolated func sessionManager(
        _ sessionManager: GCKSessionManager,
        didSuspend session: GCKCastSession,
        with reason: GCKConnectionSuspendReason
    ) {
        runOnMainActor { controller in
            controller.detachFromCurrentSession()
            controller.sessionStatusText = "Suspended"
            controller.sessionStatusTone = .warn
            controller.isSessionConnected = false
        }
    }
}

// MARK: - GCKRemoteMediaClientListener

extension MyLgCastSessionController: GCKRemoteMediaClientListener {
    public nonisolated func remoteMediaClient(
        _ client: GCKRemoteMediaClient,
        didUpdate mediaStatus: GCKMediaStatus?
    ) {
        let monoMs = MyIosSenderBenchmarkTracker.currentMonotonicMs()
        runOnMainActor { controller in
            controller.handleMediaStatusUpdate(mediaStatus, monoNowMs: monoMs)
        }
    }
}

// MARK: - GCKGenericChannelDelegate

extension MyLgCastSessionController: GCKGenericChannelDelegate {
    public nonisolated func cast(
        _ channel: GCKGenericChannel,
        didReceiveTextMessage message: String,
        withNamespace protocolNamespace: String
    ) {
        guard protocolNamespace == MyLgIosSenderConstants.customNamespace else { return }
        runOnMainActor { controller in
            controller.handleReceiverNamespaceMessage(message)
        }
    }

    public nonisolated func castChannelDidConnect(_ channel: GCKGenericChannel) {
        runOnMainActor { controller in
            controller.sendGetTelemetryIfNeeded(on: channel)
        }
    }

    public nonisolated func cast(
        _ channel: GCKCastChannel,
        didChangeWritableState writable: Bool
    ) {
        guard writable else { return }
        runOnMainActor { controller in
            controller.sendGetTelemetryIfNeeded(on: channel)
        }
    }
}

// MARK: - GCKRequestDelegate

extension MyLgCastSessionController: GCKRequestDelegate {
    public nonisolated func requestDidComplete(_ request: GCKRequest) {
        runOnMainActor { controller in
            if controller.activeLoadRequest === request {
                controller.activeLoadRequest = nil
                controller.showToast("Media LOAD accepted by LG TV receiver.", tone: .info)
            }
        }
    }

    public nonisolated func request(_ request: GCKRequest, didFailWithError error: GCKError) {
        runOnMainActor { controller in
            if controller.activeLoadRequest === request {
                controller.activeLoadRequest = nil
            }
            controller.recordAndPush(
                level: .error,
                tag: MyLgIosSenderConstants.senderLogTag,
                eventType: "LOAD_ERROR",
                message: "Sender loadMedia failed: \(error.localizedDescription)",
                detailedErrorCode: 905,
                errorReason: error.localizedDescription,
                data: [
                    "gckErrorCode": .number(Double(error.code)),
                    "platform": .string("iOS"),
                ]
            )
            controller.showToast("Media load failed: \(error.localizedDescription)", tone: .error)
        }
    }

    public nonisolated func request(_ request: GCKRequest, didAbortWith abortReason: GCKRequestAbortReason) {
        runOnMainActor { controller in
            if controller.activeLoadRequest === request {
                controller.activeLoadRequest = nil
            }
        }
    }
}
