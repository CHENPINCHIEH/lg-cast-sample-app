import SwiftUI

struct ContentView: View {
    @ObservedObject var controller: MyLgCastSessionController

    private let metricColumns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    headerStatusBar

                    if let toast = controller.toastMessage {
                        toastBanner(message: toast, tone: controller.toastTone)
                    }

                    configurationPanel
                    benchmarkMetricsPanel
                    capturedEventsPanel
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("LG TV iOS Sender")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    MyGckCastButtonView(tintColor: .systemBlue) {
                        controller.markCastButtonTapped()
                    }
                    .frame(width: 32, height: 32)
                }
            }
            .sheet(isPresented: Binding(
                get: { controller.exportedFileUrl != nil },
                set: { isPresented in
                    if !isPresented {
                        controller.exportedFileUrl = nil
                    }
                }
            )) {
                if let url = controller.exportedFileUrl {
                    MyActivityShareSheet(activityItems: [url])
                }
            }
        }
    }

    // MARK: - Top Status Pills

    private var headerStatusBar: some View {
        HStack(spacing: 8) {
            statusPill(text: controller.sdkStatusText, tone: controller.sdkStatusTone)
            statusPill(text: controller.sessionStatusText, tone: controller.sessionStatusTone)
            Spacer(minLength: 0)
        }
    }

    private func statusPill(text: String, tone: MyStatusPillTone) -> some View {
        let dotColor: Color
        let bgColor: Color
        let fgColor: Color
        switch tone {
        case .ok:
            dotColor = .green
            bgColor = Color.green.opacity(0.14)
            fgColor = Color(red: 0.08, green: 0.45, blue: 0.20)
        case .warn:
            dotColor = .orange
            bgColor = Color.orange.opacity(0.14)
            fgColor = Color(red: 0.65, green: 0.36, blue: 0.0)
        case .error:
            dotColor = .red
            bgColor = Color.red.opacity(0.14)
            fgColor = Color(red: 0.72, green: 0.12, blue: 0.12)
        case .neutral:
            dotColor = .gray
            bgColor = Color(.secondarySystemFill)
            fgColor = .secondary
        }

        return HStack(spacing: 6) {
            Circle()
                .fill(dotColor)
                .frame(width: 8, height: 8)
            Text(text)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .foregroundStyle(fgColor)
        .background(bgColor, in: Capsule())
    }

    private func toastBanner(message: String, tone: MyToastTone) -> some View {
        let borderColor: Color
        let bgColor: Color
        switch tone {
        case .info:
            borderColor = .blue
            bgColor = Color.blue.opacity(0.10)
        case .warn:
            borderColor = .orange
            bgColor = Color.orange.opacity(0.12)
        case .error:
            borderColor = .red
            bgColor = Color.red.opacity(0.12)
        }

        return HStack(alignment: .top, spacing: 8) {
            Image(systemName: tone == .error ? "exclamationmark.triangle.fill" : "info.circle.fill")
                .foregroundStyle(borderColor)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.primary)
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(bgColor, in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(borderColor.opacity(0.35), lineWidth: 1)
        )
    }

    // MARK: - Panel 1: Receiver & Media Configuration

    private var configurationPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Receiver & Media Configuration")
                        .font(.headline)
                    Text("Configure your registered Cast Custom Receiver App ID and test stream")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                MyGckCastButtonView(tintColor: .systemBlue) {
                    controller.markCastButtonTapped()
                }
                .frame(width: 32, height: 32)
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("Custom Receiver App ID")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                TextField("e.g. C40D47B3", text: $controller.appIdInput)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.system(.subheadline, design: .monospaced))
                    .padding(10)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
                    .onSubmit { controller.persistAppIdIfValid() }
            }

            if controller.appIdRequiresRestart {
                Text("Saved App ID differs from active SDK ID (\(controller.activeSdkAppId)). Relaunch the app and ensure _\(controller.appIdInput.uppercased())._googlecast._tcp is in Info.plist NSBonjourServices.")
                    .font(.caption2)
                    .foregroundStyle(.orange)
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("Test Media URL (HTTP/HTTPS)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                TextField("https://...", text: $controller.mediaUrlInput)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.subheadline)
                    .padding(10)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
                    .onSubmit { controller.persistMediaSettings() }
            }

            HStack {
                Text("Content Type")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Picker("Content Type", selection: $controller.selectedContentType) {
                    ForEach(MyMediaContentType.allCases) { type in
                        Text(type.displayName).tag(type)
                    }
                }
                .pickerStyle(.menu)
                .onChange(of: controller.selectedContentType) { _ in
                    controller.persistMediaSettings()
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("Dashboard Collector URL (optional live push)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                TextField(
                    "http://<mac-lan-ip>:3080/api/logs or leave blank",
                    text: $controller.collectorUrlInput
                )
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.subheadline)
                .padding(10)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
                .onSubmit { controller.persistCollectorUrl() }
            }

            Toggle(isOn: $controller.autoLoadOnConnect) {
                Text("Auto-load media immediately on connect (accurate End-to-End Click-to-Play)")
                    .font(.caption)
            }
            .onChange(of: controller.autoLoadOnConnect) { _ in
                controller.persistMediaSettings()
            }

            Divider()

            // Primary Cast & Playback Controls
            LazyVGrid(columns: metricColumns, spacing: 8) {
                Button {
                    controller.presentCastPicker()
                } label: {
                    Label("Connect & Cast", systemImage: "tv.badge.wifi")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)

                Button {
                    controller.loadConfiguredMedia()
                } label: {
                    Label("Load Media", systemImage: "play.rectangle")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)

                Button {
                    controller.togglePlayPause()
                } label: {
                    Label(
                        controller.isPlayingRemoteMedia ? "Pause" : "Play / Pause",
                        systemImage: controller.isPlayingRemoteMedia ? "pause.fill" : "playpause.fill"
                    )
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)

                Button(role: .destructive) {
                    controller.stopAndDisconnect()
                } label: {
                    Label("Stop & Disconnect", systemImage: "xmark.circle")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
            }

            // Export, Collector Push, and Reset Controls
            HStack(spacing: 8) {
                Button {
                    controller.pushAllEntriesToDashboard()
                } label: {
                    Text("Push Dashboard")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)

                Button {
                    controller.exportBenchmarkLogFile()
                } label: {
                    Label("Export .json", systemImage: "square.and.arrow.up")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)

                Button {
                    controller.resetRun()
                } label: {
                    Text("Reset")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(16)
        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    // MARK: - Panel 2: Latency & Buffer Benchmark (6 KPI Cards)

    private var benchmarkMetricsPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Latency & Buffer Benchmark")
                        .font(.headline)
                    Text("Session: \(controller.sessionId)")
                        .font(.system(.caption2, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer()
                Text(controller.stage)
                    .font(.system(.caption2, design: .monospaced).weight(.bold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.blue.opacity(0.12), in: Capsule())
                    .foregroundStyle(.blue)
            }

            LazyVGrid(columns: metricColumns, spacing: 10) {
                metricCard(
                    title: "Click-to-Connect Time",
                    origin: "Sender",
                    isReceiver: false,
                    value: formatMs(controller.clickToConnectMs),
                    subtitle: "Route Selected → Session Started"
                )

                metricCard(
                    title: "Receiver Boot Time",
                    origin: "Receiver",
                    isReceiver: true,
                    value: formatMs(controller.receiverBootMs),
                    subtitle: "performance.now() = 0 → READY"
                )

                metricCard(
                    title: "Load-to-Play Latency",
                    origin: "Receiver",
                    isReceiver: true,
                    value: formatMs(controller.loadToPlayMs),
                    subtitle: "LOAD Interceptor → 1st PLAYING"
                )

                metricCard(
                    title: "Initial Buffer Time",
                    origin: "Receiver",
                    isReceiver: true,
                    value: formatMs(controller.initialBufferMs),
                    subtitle: "1st BUFFERING → PLAYING"
                )

                metricCard(
                    title: "Total Buffer & Rebuffers",
                    origin: "Receiver",
                    isReceiver: true,
                    value: "\(controller.totalBufferMs) ms",
                    subtitle: "Rebuffers: \(controller.rebufferCount) • Buffer events: \(controller.bufferingCount)"
                )

                metricCard(
                    title: "End-to-End Click-to-Play",
                    origin: "Sender",
                    isReceiver: false,
                    value: formatMs(controller.clickToPlayMs),
                    subtitle: "Route Selected → PLAYER_STATE_PLAYING"
                )
            }
        }
        .padding(16)
        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    private func metricCard(
        title: String,
        origin: String,
        isReceiver: Bool,
        value: String,
        subtitle: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 4) {
                Text(title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Spacer(minLength: 2)
                originBadge(origin, isReceiver: isReceiver)
            }

            Text(value)
                .font(.system(.title3, design: .rounded).weight(.bold))
                .foregroundStyle(.primary)

            Text(subtitle)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, minHeight: 96, alignment: .topLeading)
        .padding(12)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
    }

    private func originBadge(_ label: String, isReceiver: Bool) -> some View {
        Text(label)
            .font(.system(size: 10, weight: .bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .foregroundStyle(isReceiver ? Color(red: 0.08, green: 0.45, blue: 0.20) : .blue)
            .background(
                (isReceiver ? Color.green : Color.blue).opacity(0.14),
                in: Capsule()
            )
    }

    // MARK: - Panel 3: Captured Benchmark Events

    private var capturedEventsPanel: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Captured Benchmark Events")
                    .font(.headline)
                Text("\(controller.entries.count) events captured in current run")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if controller.entries.isEmpty {
                Text("Tap \"Connect & Cast\" or the Cast icon to start capturing benchmark metrics.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 20)
            } else {
                LazyVStack(spacing: 8) {
                    ForEach(controller.entries.reversed()) { entry in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(Self.formatTime(entry.timestampMs))
                                    .font(.system(.caption2, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                originBadge(
                                    entry.isFromReceiver ? "Receiver" : "Sender",
                                    isReceiver: entry.isFromReceiver
                                )
                                Text(entry.eventType)
                                    .font(.system(.caption2, design: .monospaced).weight(.semibold))
                                    .foregroundStyle(entry.level == .error ? .red : .primary)
                                Spacer()
                            }
                            Text(entry.message)
                                .font(.caption)
                                .foregroundStyle(.primary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(10)
                        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
                    }
                }
            }
        }
        .padding(16)
        .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    // MARK: - Formatting Helpers

    private func formatMs(_ val: Int?) -> String {
        guard let val else { return "--" }
        return "\(val) ms"
    }

    private static let timeFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss.SSS"
        return formatter
    }()

    private static func formatTime(_ epochMs: Int64) -> String {
        let date = Date(timeIntervalSince1970: Double(epochMs) / 1000.0)
        return timeFormatter.string(from: date)
    }
}
