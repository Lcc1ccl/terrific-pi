// Rasterize tmux truecolor footer rows on opaque white/black terminal backgrounds.
import AppKit

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
let widths = [24, 32, 40, 48, 80, 120]
let states = ["enabled"] + widths.map { "preview \($0) cols" } + ["disabled", "active", "inactive"]
    + widths.map { "\($0) cols" } + ["new session"]
let themes: [(name: String, bg: [Double])] = [
    ("light", [255, 255, 255]),
    ("dark", [0, 0, 0]),
    ("ink-paper-light", [246, 244, 238]),
    ("ink-paper-dark", [20, 21, 23]),
    ("obsidian-mist-light", [244, 245, 248]),
    ("obsidian-mist-dark", [22, 24, 30]),
]
let column = 760
let height = 60 * states.count
let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: column * themes.count, pixelsHigh: height,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
guard let font = ["Maple Mono NF CN", "Hack Nerd Font Mono", "MesloLGS Nerd Font Mono"]
    .compactMap({ NSFont(name: $0, size: 16) }).first(where: { $0.coveredCharacterSet.contains("\u{F021}") }) else {
    print("Install a Nerd Font with nf-fa-refresh (U+F021) for the contact sheet.")
    exit(1)
}
print("Terminal sample font:", font.fontName)
func lum(_ rgb: [Double]) -> Double {
    let c = rgb.map { let v = $0 / 255; return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
let sgr = try NSRegularExpression(pattern: #"\x1b\[38;2;(\d+);(\d+);(\d+)m([^\x1b]+)"#)
for (col, entry) in themes.enumerated() {
    let mode = entry.name
    let bgRgb = entry.bg
    let bgLum = lum(bgRgb)
    let isLight = bgLum > 0.5
    let bgColor = NSColor(srgbRed: bgRgb[0] / 255, green: bgRgb[1] / 255, blue: bgRgb[2] / 255, alpha: 1)
    let labelColor = isLight ? NSColor(srgbRed: 38/255, green: 37/255, blue: 34/255, alpha: 1) : NSColor(srgbRed: 216/255, green: 214/255, blue: 207/255, alpha: 1)
    let x = col * column
    let data = try String(contentsOf: dir.appendingPathComponent(mode + ".ansi"), encoding: .utf8)
    guard data.split(separator: "\n").count == states.count else { exit(1) }
    for (index, row) in data.split(separator: "\n").enumerated() {
        let line = String(row), text = NSMutableAttributedString()
        let state = states[index]
        let preview = state.hasPrefix("preview ")
        var ratios = [Double]()
        for match in sgr.matches(in: line, range: NSRange(line.startIndex..., in: line)) {
            func field(_ i: Int) -> String { (line as NSString).substring(with: match.range(at: i)) }
            let rgb = (1...3).map { Double(field($0))! }
            let color = NSColor(srgbRed: rgb[0] / 255, green: rgb[1] / 255, blue: rgb[2] / 255, alpha: 1)
            // Both the live footer and WYSIWYG widget preview paint icon (muted) and count (text) separately;
            // in preview, muted separators may coalesce into the same SGR run ending with " ".
            if field(4).hasSuffix(" ") || text.string.hasSuffix(" ") {
                let fgLum = lum(rgb)
                ratios.append((max(fgLum, bgLum) + 0.05) / (min(fgLum, bgLum) + 0.05))
            }
            text.append(NSAttributedString(string: field(4), attributes: [.foregroundColor: color, .font: font]))
        }
        print(mode, state, text.string, "contrast:", ratios)
        let expected = state == "disabled" ? 0 : 2
        guard ratios.count == expected, ratios.allSatisfy({ $0 >= 4.5 }), text.size().width <= (preview ? CGFloat(column - 32) : 508) else { exit(1) }
        let y = height - 60 * (index + 1)
        bgColor.setFill()
        NSRect(x: x, y: y, width: column, height: 60).fill()
        "\(mode) / \(state)".draw(at: NSPoint(x: x + 16, y: y + 34), withAttributes: [.foregroundColor: labelColor, .font: font])
        text.draw(at: NSPoint(x: x + 16, y: y + 8))
    }
}
try image.representation(using: .png, properties: [:])!.write(to: dir.appendingPathComponent("ui-contact-sheet.png"))
