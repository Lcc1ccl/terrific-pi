// Rasterize tmux truecolor footer rows on opaque white/black terminal backgrounds.
import AppKit

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
let widths = [24, 32, 40, 48, 80, 120]
let states = ["enabled"] + widths.map { "preview \($0) cols" } + ["disabled", "active", "inactive"]
    + widths.map { "\($0) cols" } + ["new session"]
let column = 760
let height = 60 * states.count
let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: column * 2, pixelsHigh: height,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
guard let font = ["Maple Mono NF CN", "Hack Nerd Font Mono", "MesloLGS Nerd Font Mono"]
    .compactMap({ NSFont(name: $0, size: 16) }).first(where: { $0.coveredCharacterSet.contains("\u{F021}") }) else {
    print("Install a Nerd Font with nf-fa-refresh (U+F021) for the contact sheet.")
    exit(1)
}
print("Terminal sample font:", font.fontName)
let sgr = try NSRegularExpression(pattern: #"\x1b\[38;2;(\d+);(\d+);(\d+)m([^\x1b]+)"#)
for mode in ["light", "dark"] {
    let light = mode == "light"
    let x = light ? 0 : column
    let data = try String(contentsOf: dir.appendingPathComponent(mode + ".ansi"), encoding: .utf8)
    guard data.split(separator: "\n").count == states.count else { exit(1) }
    for (index, row) in data.split(separator: "\n").enumerated() {
        let line = String(row), text = NSMutableAttributedString()
        let state = states[index]
        let preview = state.hasPrefix("preview ")
        var ratios = [Double]()
        for match in sgr.matches(in: line, range: NSRange(line.startIndex..., in: line)) {
            func field(_ i: Int) -> String { (line as NSString).substring(with: match.range(at: i)) }
            let rgb = (1...3).map { Double(field($0))! / 255 }
            let color = NSColor(srgbRed: rgb[0], green: rgb[1], blue: rgb[2], alpha: 1)
            // The preview paints the icon and count together; the footer uses two colors.
            if preview ? field(4).contains(" 2 ·") : (field(4) == " " || text.string.hasSuffix(" ")) {
                let c = rgb.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
                let l = 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2] + 0.05
                ratios.append(light ? 1.05 / l : l / 0.05)
            }
            text.append(NSAttributedString(string: field(4), attributes: [.foregroundColor: color, .font: font]))
        }
        print(mode, state, text.string, "contrast:", ratios)
        let expected = state == "disabled" ? 0 : preview ? 1 : 2
        guard ratios.count == expected, ratios.allSatisfy({ $0 >= 4.5 }), text.size().width <= (preview ? CGFloat(column - 32) : 508) else { exit(1) }
        let y = height - 60 * (index + 1)
        (light ? NSColor.white : NSColor.black).setFill()
        NSRect(x: x, y: y, width: column, height: 60).fill()
        "\(mode) / \(state)".draw(at: NSPoint(x: x + 16, y: y + 34), withAttributes: [.foregroundColor: light ? NSColor.black : .white, .font: font])
        text.draw(at: NSPoint(x: x + 16, y: y + 8))
    }
}
try image.representation(using: .png, properties: [:])!.write(to: dir.appendingPathComponent("ui-contact-sheet.png"))
