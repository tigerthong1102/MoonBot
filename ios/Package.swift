// swift-tools-version: 5.9
// Modified for StartupBot; original copyright and license retained.
import PackageDescription

let package = Package(
    name: "CompanionCore",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [
        .library(name: "CompanionCore", targets: ["CompanionCore"])
    ],
    dependencies: [
        .package(url: "https://github.com/weichsel/ZIPFoundation.git", exact: "0.9.21")
    ],
    targets: [
        .target(name: "CompanionCore", dependencies: ["ZIPFoundation"], resources: [.copy("PdfSandbox")]),
        .testTarget(
            name: "CompanionCoreTests",
            dependencies: ["CompanionCore", "ZIPFoundation"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
