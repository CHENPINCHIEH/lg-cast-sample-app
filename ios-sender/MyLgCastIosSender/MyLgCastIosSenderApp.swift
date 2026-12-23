import SwiftUI
import UIKit

final class MyLgCastAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        MainActor.assumeIsolated {
            MyLgCastSessionController.shared.initializeCastSdkIfNeeded()
        }
        return true
    }
}

@main
struct MyLgCastIosSenderApp: App {
    @UIApplicationDelegateAdaptor(MyLgCastAppDelegate.self) private var appDelegate
    @StateObject private var controller = MyLgCastSessionController.shared

    var body: some Scene {
        WindowGroup {
            ContentView(controller: controller)
                .onAppear {
                    controller.initializeCastSdkIfNeeded()
                }
        }
    }
}
