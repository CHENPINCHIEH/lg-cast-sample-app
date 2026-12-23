import XCTest
@testable import MyLgCastIosSender

final class MyIosSenderBenchmarkTrackerTests: XCTestCase {
    func testMonotonicClickToConnectAndClickToPlay() {
        let tracker = MyIosSenderBenchmarkTracker(sessionId: "ios-initial-run")
        tracker.markPickerClicked(monoNowMs: 10_000.0)
        tracker.markRouteSelected(monoNowMs: 10_250.0)

        let connectMs = tracker.markSessionConnected(monoNowMs: 11_120.4, isWarmResumed: false)
        XCTAssertEqual(connectMs, 870)
        XCTAssertEqual(tracker.clickToConnectMs, 870)
        XCTAssertEqual(tracker.launchMode, "cold")
        XCTAssertEqual(tracker.stage, "SESSION_STARTED")

        let clickToPlayMs = tracker.markFirstPlaying(monoNowMs: 12_890.6)
        XCTAssertEqual(clickToPlayMs, 2641)
        XCTAssertEqual(tracker.clickToPlayMs, 2641)
        XCTAssertEqual(tracker.stage, "PLAYING")

        // Subsequent PLAYING events must not overwrite the initial Click-to-Play latency.
        XCTAssertNil(tracker.markFirstPlaying(monoNowMs: 18_000.0))
        XCTAssertEqual(tracker.clickToPlayMs, 2641)
    }

    func testReceiverMetricsAlignmentAndJsonExportParity() throws {
        let tracker = MyIosSenderBenchmarkTracker(sessionId: "lg-ios-sender-temp")
        tracker.markRouteSelected(monoNowMs: 1_000.0)
        tracker.recordLogEntry(
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "SYSTEM",
            message: "Route selected"
        )
        let connectMs = tracker.markSessionConnected(monoNowMs: 1_450.0, isWarmResumed: false)
        tracker.recordLogEntry(
            tag: MyLgIosSenderConstants.senderLogTag,
            eventType: "SYSTEM",
            message: "Connected",
            clickToConnectMs: connectMs
        )

        let receiverPayload = MyReceiverMetricsPayload(
            type: "METRICS_UPDATE",
            stage: "PLAYING",
            sessionId: "lg-tv-canonical-123",
            userAgent: "Mozilla/5.0 CrKey/1.56",
            capabilities: MyDeviceCapabilities(isHdrSupported: true, isDvSupported: false),
            contentId: MyLgIosSenderConstants.defaultMediaUrl,
            receiverBootMs: 1940.2,
            loadToPlayMs: 1690.4,
            initialBufferMs: 508.1,
            totalBufferMs: 508.1,
            rebufferCount: 0,
            bufferingCount: 1,
            errorCount: 0
        )
        tracker.applyReceiverMetrics(receiverPayload)

        XCTAssertEqual(tracker.sessionId, "lg-tv-canonical-123")
        XCTAssertTrue(tracker.entries.allSatisfy { $0.sessionId == "lg-tv-canonical-123" })
        XCTAssertEqual(tracker.receiverBootMs, 1940)
        XCTAssertEqual(tracker.loadToPlayMs, 1690)
        XCTAssertEqual(tracker.initialBufferMs, 508)
        XCTAssertEqual(tracker.totalBufferMs, 508)
        XCTAssertEqual(tracker.rebufferCount, 0)
        XCTAssertEqual(tracker.bufferingCount, 1)
        XCTAssertEqual(tracker.capabilities.isHdrSupported, true)
        XCTAssertEqual(tracker.capabilities.isDvSupported, false)

        let data = try tracker.exportJsonData(prettyPrinted: false)
        let decoded = try JSONDecoder().decode(MySenderExportEnvelope.self, from: data)
        XCTAssertEqual(decoded.entries.count, 2)
        XCTAssertEqual(decoded.entries[0].sessionId, "lg-tv-canonical-123")
        XCTAssertEqual(decoded.entries[1].clickToConnectMs, 450)
        XCTAssertEqual(decoded.entries[1].source, "receiver_live")
    }

    func testValidatorsRejectUnsafeSchemesAndNormalizeCollectorPath() {
        XCTAssertEqual(MyIosSenderValidator.normalizeAppId(" c40d47b3 "), "C40D47B3")
        XCTAssertNil(MyIosSenderValidator.normalizeAppId("NOT_HEX!"))
        XCTAssertNil(MyIosSenderValidator.normalizeAppId("123"))

        XCTAssertNotNil(MyIosSenderValidator.validateHttpUrl("https://example.com/video.mp4"))
        XCTAssertNotNil(MyIosSenderValidator.validateHttpUrl("http://192.168.1.10:8080/a.mp4"))
        XCTAssertNil(MyIosSenderValidator.validateHttpUrl("javascript:alert(1)"))
        XCTAssertNil(MyIosSenderValidator.validateHttpUrl("file:///etc/passwd"))

        let lanResult = MyIosSenderValidator.checkCollectorUrl("http://192.168.50.10:3080/")
        XCTAssertTrue(lanResult.allowed)
        XCTAssertEqual(lanResult.endpointUrl?.absoluteString, "http://192.168.50.10:3080/api/logs")

        let existingPath = MyIosSenderValidator.checkCollectorUrl("https://collector.example.com/api/logs")
        XCTAssertTrue(existingPath.allowed)
        XCTAssertEqual(existingPath.endpointUrl?.absoluteString, "https://collector.example.com/api/logs")

        let emptyResult = MyIosSenderValidator.checkCollectorUrl("   ")
        XCTAssertFalse(emptyResult.allowed)
    }
}
