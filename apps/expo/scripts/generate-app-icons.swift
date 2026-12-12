// Renders every Pagewell icon and logo asset from one mark definition:
// app icons (primary + alternates), website favicons, the touch and store
// icons, the multi-size ICO, both SVG marks, and the Open Graph card.
// Run: swift apps/expo/scripts/generate-app-icons.swift
import AppKit
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

// MARK: Mark geometry on a 1024 grid (y down)
// A "P" whose bowl is a well: a ring with a page dropped in the middle.
// Colours are Virtus's (virtus web/lib/shared/brand/vi-mark.json): the primary
// icon is the `paper-coral` colorway, ink on paper with the coral dot.

let grid: CGFloat = 1024
let bowlCenter = CGPoint(x: 512, y: 430)
let bowlOuter: CGFloat = 230
let bowlInner: CGFloat = 110
let stemLeft: CGFloat = 282
let stemRight: CGFloat = 402
let stemEnd: CGFloat = 764  // centre of the round foot; the foot reaches y 824
let dotRadius: CGFloat = 56
let tileRadius: CGFloat = 224  // rounded-square corner for web icons
let tileMarkScale: CGFloat = 1.16  // larger mark on web tiles so 16px stays legible

let paper = "#FAF9F5"  // Virtus paper ground
let ink = "#141414"  // Virtus ink (light)
let ivory = "#F5F4EF"  // Virtus ink (dark)
let coral = "#EB5E42"  // Virtus accent
let night = "#0B0B0C"  // Virtus night ground
let ogBackground = "#1B1A18"  // Virtus ivory-95, the website ground

let colorways: [(name: String, background: String, ink: String, accent: String)] = [
  ("paper", paper, ink, coral),
  ("teal", "#09606B", ivory, "#6FDCE8"),
  ("blue", "#245493", ivory, "#9CC2FF"),
  ("indigo", "#414781", ivory, "#B3B8FF"),
  ("violet", "#66437D", ivory, "#DDB2F7"),
  ("rose", "#84465F", ivory, "#FFB3CF"),
  ("red", "#8D403D", ivory, "#FFA89E"),
  ("orange", "#925134", ivory, "#FFBE8C"),
  ("gold", "#80651F", ivory, "#F7D774"),
  ("black", night, ivory, coral),
]

func color(_ hex: String, _ alpha: CGFloat = 1) -> CGColor {
  let value = UInt64(hex.dropFirst(), radix: 16)!
  return CGColor(
    srgbRed: CGFloat((value >> 16) & 0xff) / 255,
    green: CGFloat((value >> 8) & 0xff) / 255,
    blue: CGFloat(value & 0xff) / 255,
    alpha: alpha
  )
}

func circle(_ center: CGPoint, _ radius: CGFloat) -> CGRect {
  CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
}

func ringPath() -> CGPath {
  let path = CGMutablePath()
  path.addEllipse(in: circle(bowlCenter, bowlOuter))
  path.addEllipse(in: circle(bowlCenter, bowlInner))
  return path
}

func stemPath() -> CGPath {
  let path = CGMutablePath()
  let footRadius = (stemRight - stemLeft) / 2
  path.move(to: CGPoint(x: stemLeft, y: bowlCenter.y))
  path.addLine(to: CGPoint(x: stemRight, y: bowlCenter.y))
  path.addLine(to: CGPoint(x: stemRight, y: stemEnd))
  path.addArc(
    center: CGPoint(x: stemLeft + footRadius, y: stemEnd),
    radius: footRadius, startAngle: 0, endAngle: .pi, clockwise: false)
  path.closeSubpath()
  return path
}

func markSVG(ink: String, accent: String, scale: CGFloat) -> String {
  let offset = grid / 2 * (1 - scale)
  let foot = (stemRight - stemLeft) / 2
  let n = { (v: CGFloat) in String(format: "%g", Double(v)) }
  let ring = [bowlOuter, bowlInner].map { r in
    "M\(n(bowlCenter.x - r)) \(n(bowlCenter.y))a\(n(r)) \(n(r)) 0 1 0 \(n(r * 2)) 0a\(n(r)) \(n(r)) 0 1 0 \(n(-r * 2)) 0Z"
  }.joined()
  let transform = scale == 1 ? "" : " transform=\"matrix(\(n(scale)) 0 0 \(n(scale)) \(n(offset)) \(n(offset)))\""
  return """
      <g\(transform)>
        <path fill="\(ink)" fill-rule="evenodd" d="\(ring)"/>
        <path fill="\(ink)" d="M\(n(stemLeft)) \(n(bowlCenter.y))H\(n(stemRight))V\(n(stemEnd))a\(n(foot)) \(n(foot)) 0 0 1 \(n(-foot * 2)) 0Z"/>
        <circle cx="\(n(bowlCenter.x))" cy="\(n(bowlCenter.y))" r="\(n(dotRadius))" fill="\(accent)"/>
      </g>
    """
}

func iconSVG(tile: Bool) -> String {
  let background = tile
    ? "<rect width=\"1024\" height=\"1024\" rx=\"\(Int(tileRadius))\" fill=\"\(paper)\"/>"
    : "<rect width=\"1024\" height=\"1024\" fill=\"\(paper)\"/>"
  return """
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
      <title>Pagewell</title>
      \(background)
    \(markSVG(ink: ink, accent: coral, scale: tile ? tileMarkScale : 1))
    </svg>

    """
}

// MARK: Raster drawing

/// Draws the mark so its 1024 grid fills `rect`, given in top-left canvas coordinates.
func drawMark(_ ctx: CGContext, canvasHeight: CGFloat, rect: CGRect, ink: String, accent: String) {
  let s = rect.width / grid
  ctx.saveGState()
  ctx.concatenate(CGAffineTransform(a: s, b: 0, c: 0, d: -s, tx: rect.minX, ty: canvasHeight - rect.minY))
  ctx.setFillColor(color(ink))
  ctx.addPath(ringPath())
  ctx.fillPath(using: .evenOdd)
  ctx.addPath(stemPath())
  ctx.fillPath()
  ctx.setFillColor(color(accent))
  ctx.fillEllipse(in: circle(bowlCenter, dotRadius))
  ctx.restoreGState()
}

func makeContext(width: Int, height: Int, opaque: Bool) -> CGContext {
  let ctx = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: (opaque ? CGImageAlphaInfo.noneSkipLast : .premultipliedLast).rawValue)!
  ctx.interpolationQuality = .high
  ctx.setShouldAntialias(true)
  return ctx
}

func icon(size: Int, background: String, ink: String, accent: String, tile: Bool) -> CGImage {
  let n = CGFloat(size)
  let ctx = makeContext(width: size, height: size, opaque: !tile)
  let bounds = CGRect(x: 0, y: 0, width: n, height: n)
  ctx.setFillColor(color(background))
  if tile {
    let r = tileRadius / grid * n
    ctx.addPath(CGPath(roundedRect: bounds, cornerWidth: r, cornerHeight: r, transform: nil))
    ctx.fillPath()
  } else {
    ctx.fill(bounds)
  }
  let markSize = n * (tile ? tileMarkScale : 1)
  let inset = (n - markSize) / 2
  drawMark(ctx, canvasHeight: n, rect: CGRect(x: inset, y: inset, width: markSize, height: markSize), ink: ink, accent: accent)
  return ctx.makeImage()!
}

func pngData(_ image: CGImage) -> Data {
  let data = NSMutableData()
  let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(destination, image, nil)
  precondition(CGImageDestinationFinalize(destination))
  return data as Data
}

func write(_ data: Data, to url: URL) throws {
  try data.write(to: url)
  print("Rendered \(url.path)")
}

func icoData(_ images: [(size: Int, png: Data)]) -> Data {
  var data = Data()
  func le16(_ v: Int) { data.append(contentsOf: [UInt8(v & 0xff), UInt8(v >> 8 & 0xff)]) }
  func le32(_ v: Int) { le16(v & 0xffff); le16(v >> 16) }
  le16(0); le16(1); le16(images.count)
  var offset = 6 + images.count * 16
  for image in images {
    data.append(contentsOf: [UInt8(image.size % 256), UInt8(image.size % 256), 0, 0])
    le16(1); le16(32); le32(image.png.count); le32(offset)
    offset += image.png.count
  }
  for image in images { data.append(image.png) }
  return data
}

// MARK: Open Graph card

func registerFonts(_ directory: URL) {
  for name in ["hanken-grotesk-latin", "dm-mono-latin"] {
    let url = directory.appendingPathComponent("fonts/\(name).woff2")
    CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
  }
}

func drawText(
  _ ctx: CGContext, _ text: String, font: String, size: CGFloat, color fill: CGColor,
  x: CGFloat, baseline: CGFloat, canvasHeight: CGFloat, tracking: CGFloat = 0, alignRight: Bool = false
) {
  let ctFont = CTFontCreateWithName(font as CFString, size, nil)
  precondition(CTFontCopyPostScriptName(ctFont) as String == font, "Missing font \(font)")
  let attributes: [NSAttributedString.Key: Any] = [
    NSAttributedString.Key(kCTFontAttributeName as String): ctFont,
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): fill,
    NSAttributedString.Key(kCTKernAttributeName as String): tracking,
  ]
  let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
  let width = CTLineGetTypographicBounds(line, nil, nil, nil)
  ctx.textPosition = CGPoint(x: alignRight ? x - width : x, y: canvasHeight - baseline)
  CTLineDraw(line, ctx)
}

func ogImage() -> CGImage {
  let (w, h): (CGFloat, CGFloat) = (1200, 630)
  let ctx = makeContext(width: Int(w), height: Int(h), opaque: true)
  ctx.setFillColor(color(ogBackground))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

  // Ripples spreading out of the well, centred on the big mark's dot.
  let markSize: CGFloat = 560
  let dot = CGPoint(x: 968, y: 292)
  let markRect = CGRect(
    x: dot.x - bowlCenter.x / grid * markSize, y: dot.y - bowlCenter.y / grid * markSize,
    width: markSize, height: markSize)
  ctx.setLineWidth(2)
  for (index, radius) in [190, 270, 350, 430, 510].enumerated() {
    ctx.setStrokeColor(color(coral, 0.2 - CGFloat(index) * 0.035))
    ctx.strokeEllipse(in: circle(CGPoint(x: dot.x, y: h - dot.y), CGFloat(radius)))
  }
  drawMark(ctx, canvasHeight: h, rect: markRect, ink: ivory, accent: coral)

  // Lockup: tile + wordmark.
  let tile = icon(size: 128, background: paper, ink: ink, accent: coral, tile: true)
  ctx.draw(tile, in: CGRect(x: 80, y: h - 72 - 56, width: 56, height: 56))
  drawText(ctx, "Pagewell", font: "HankenGrotesk-Regular_SemiBold", size: 40, color: color(ivory),
           x: 152, baseline: 114, canvasHeight: h, tracking: -0.6)

  drawText(ctx, "The everything app", font: "HankenGrotesk-Regular_Bold", size: 78, color: color(ivory),
           x: 76, baseline: 322, canvasHeight: h, tracking: -2.4)
  drawText(ctx, "for developer teams.", font: "HankenGrotesk-Regular_Bold", size: 78, color: color(coral),
           x: 76, baseline: 408, canvasHeight: h, tracking: -2.4)
  drawText(ctx, "Notifications · Approvals · Live Activities · On-call", font: "HankenGrotesk-Regular",
           size: 26, color: color(ivory, 0.72), x: 80, baseline: 470, canvasHeight: h, tracking: -0.2)
  drawText(ctx, "pagewell.xyz", font: "DMMono-Regular", size: 24, color: color(ivory, 0.9),
           x: 80, baseline: 558, canvasHeight: h)
  return ctx.makeImage()!
}

// MARK: Outputs

let expoRoot = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent()
  .deletingLastPathComponent()
let assets = expoRoot.appendingPathComponent("assets")
let alternates = assets.appendingPathComponent("app-icons")
let web = expoRoot.deletingLastPathComponent().appendingPathComponent("website/public")
try FileManager.default.createDirectory(at: alternates, withIntermediateDirectories: true)

for way in colorways {
  let destination = way.name == "paper"
    ? assets.appendingPathComponent("icon.png")
    : alternates.appendingPathComponent("\(way.name).png")
  try write(pngData(icon(size: 1024, background: way.background, ink: way.ink, accent: way.accent, tile: false)), to: destination)
}

try write(Data(iconSVG(tile: false).utf8), to: assets.appendingPathComponent("icon.svg"))
try write(Data(iconSVG(tile: true).utf8), to: web.appendingPathComponent("favicon.svg"))

let tiles: [(file: String, size: Int, tile: Bool)] = [
  ("favicon-32.png", 32, true),
  ("favicon.png", 512, true),
  ("icon-512.png", 512, true),
  ("apple-touch-icon.png", 180, false),
  ("apple-touch-icon-precomposed.png", 180, false),
  ("app-store-icon.png", 960, false),
]
for entry in tiles {
  let image = icon(size: entry.size, background: paper, ink: ink, accent: coral, tile: entry.tile)
  try write(pngData(image), to: web.appendingPathComponent(entry.file))
}

let ico = [16, 32, 48].map { ($0, pngData(icon(size: $0, background: paper, ink: ink, accent: coral, tile: true))) }
try write(icoData(ico), to: web.appendingPathComponent("favicon.ico"))

registerFonts(web)
try write(pngData(ogImage()), to: web.appendingPathComponent("ogimage.png"))
