import SwiftUI

/// The website's look (cloud/site/site.css): warm paper, off-white cards, dark ink, a serif for titles.
enum Theme {
    static let paper = Color(light: 0xf4f0e6, dark: 0x15171b)
    static let card = Color(light: 0xfffdf8, dark: 0x1c1f25)
    static let ink = Color(light: 0x1a1c21, dark: 0xefeae0)
    static let ink2 = Color(light: 0x45474e, dark: 0xc3beb4)
    static let ink3 = Color(light: 0x5f6168, dark: 0xa29e96)
    static let rule = Color(light: 0xd8cfbb, dark: 0x30333b)
    static let blue = Color(light: 0x1c64b8, dark: 0x6fb0f7)
    static func title(_ style: Font.TextStyle) -> Font { .system(style, design: .serif).weight(.semibold) }
}

extension Color {
    init(light: UInt32, dark: UInt32) {
        func ui(_ v: UInt32) -> UIColor {
            UIColor(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
        }
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? ui(dark) : ui(light) })
    }
}

/// The logo, as on the website: a ring in the three colours around a house, on a dark tile.
struct Logo: View {
    var size: CGFloat = 64
    var body: some View {
        let s = size / 64
        ZStack {
            RoundedRectangle(cornerRadius: 14 * s, style: .continuous).fill(Color(red: 0x16 / 255, green: 0x18 / 255, blue: 0x1d / 255))
            ForEach(Array([(0.0, 63.0 / 119.38, 0x2f8cf0), (63.0 / 119.38, 96.0 / 119.38, 0xee6b2b), (96.0 / 119.38, 1.0, 0x00b08e)].enumerated()), id: \.offset) { _, arc in
                Circle().trim(from: arc.0, to: arc.1)
                    .stroke(Color(light: UInt32(arc.2), dark: UInt32(arc.2)), lineWidth: 8 * s)
                    .rotationEffect(.degrees(-90))
                    .frame(width: 38 * s, height: 38 * s)
            }
            Path { p in
                p.move(to: CGPoint(x: 24.5, y: 31.75)); p.addLine(to: CGPoint(x: 32, y: 24.75)); p.addLine(to: CGPoint(x: 39.5, y: 31.75))
                p.addLine(to: CGPoint(x: 39.5, y: 39.25)); p.addLine(to: CGPoint(x: 24.5, y: 39.25)); p.closeSubpath()
            }
            .applying(CGAffineTransform(scaleX: s, y: s))
            .fill(Color(red: 0xf4 / 255, green: 0xef / 255, blue: 0xe4 / 255))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension View {
    /// A Form or List on the website's paper, with its cards for rows.
    func themedForm() -> some View {
        scrollContentBackground(.hidden).background(Theme.paper).tint(Theme.blue)
    }
}
