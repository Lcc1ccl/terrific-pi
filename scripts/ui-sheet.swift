// Rasterize terminal cells at 9 x 18 pixels, without rescaling or font fallback drift.
import AppKit

struct Run: Decodable {
    let x, width: Int
    let part: String
    let fg, bg: [CGFloat]
    let bold: Bool
}
struct Frame: Decodable {
    let label: String
    let width, height: Int
    let rows: [[Run]]
    let paper: [CGFloat]
}
func color(_ rgb: [CGFloat]) -> NSColor {
    NSColor(srgbRed: rgb[0]/255, green: rgb[1]/255, blue: rgb[2]/255, alpha: 1)
}
func draw(_ text: String, _ at: NSPoint, _ fg: NSColor, _ bold: Bool) {
    let font = NSFont(name: bold ? "Menlo-Bold" : "Menlo", size: 14.94)!
    (text as NSString).draw(at: at, withAttributes: [.font: font, .foregroundColor: fg])
}
let frames = try JSONDecoder().decode([Frame].self, from: FileHandle.standardInput.readDataToEndOfFile())
let height = ((frames.count + 1) / 2) * 480 + 12
let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1488, pixelsHigh: height,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
NSColor(white: 0.15, alpha: 1).setFill()
NSRect(x: 0, y: 0, width: 1488, height: height).fill()
for (i, frame) in frames.enumerated() {
    let x = 16 + i % 2 * 736, y = height - 38 - i / 2 * 480
    draw(frame.label, NSPoint(x: x, y: y + 9), .white, true)
    color(frame.paper).setFill()
    NSRect(x: x, y: y - frame.height * 18, width: frame.width * 9, height: frame.height * 18).fill()
    for (j, row) in frame.rows.enumerated() {
        for run in row {
            let rect = NSRect(x: x + run.x * 9, y: y - (j + 1) * 18, width: run.width * 9, height: 18)
            color(run.bg).setFill()
            rect.fill()
            NSGraphicsContext.saveGraphicsState()
            rect.clip()
            draw(run.part, rect.origin, color(run.fg), run.bold)
            NSGraphicsContext.restoreGraphicsState()
        }
    }
}
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
