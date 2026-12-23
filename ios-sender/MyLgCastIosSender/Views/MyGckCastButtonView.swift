import GoogleCast
import SwiftUI

/// SwiftUI wrapper around the official Google Cast `GCKUICastButton`.
struct MyGckCastButtonView: UIViewRepresentable {
    var tintColor: UIColor = .systemBlue
    var onTap: (() -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator(onTap: onTap)
    }

    func makeUIView(context: Context) -> GCKUICastButton {
        let button = GCKUICastButton(frame: CGRect(x: 0, y: 0, width: 32, height: 32))
        button.tintColor = tintColor
        button.addTarget(
            context.coordinator,
            action: #selector(Coordinator.handleTouchDown),
            for: .touchDown
        )
        return button
    }

    func updateUIView(_ uiView: GCKUICastButton, context: Context) {
        uiView.tintColor = tintColor
        context.coordinator.onTap = onTap
    }

    final class Coordinator: NSObject {
        var onTap: (() -> Void)?

        init(onTap: (() -> Void)?) {
            self.onTap = onTap
        }

        @objc func handleTouchDown() {
            onTap?()
        }
    }
}
