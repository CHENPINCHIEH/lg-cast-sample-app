import SwiftUI
import UIKit

/// Native iOS Share Sheet wrapper for exporting `.json` benchmark logs via AirDrop or Files.
struct MyActivityShareSheet: UIViewControllerRepresentable {
    let activityItems: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: activityItems, applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}
