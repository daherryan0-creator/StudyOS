// StudyOS on-device text recognition (macOS Vision framework). Nothing leaves the Mac.
//
//   studyos-ocr <file.pdf|image> [pages]        pages: "all" (default) or "1,4,7"
//
// Prints one JSON object per page on stdout:
//   {"page":1,"text":"...","confidence":0.83,"lines":42}
// confidence = character-weighted mean of Vision's top-candidate confidences (0–1).
import AppKit
import Foundation
import PDFKit
import Vision

struct PageResult: Encodable {
  let page: Int
  let text: String
  let confidence: Double
  let lines: Int
}

func emit(_ r: PageResult) {
  let data = try! JSONEncoder().encode(r)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func recognize(_ image: CGImage, page: Int) -> PageResult {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  request.recognitionLanguages = ["en-US"]
  request.minimumTextHeight = 0.008
  let handler = VNImageRequestHandler(cgImage: image, options: [:])
  do { try handler.perform([request]) } catch { return PageResult(page: page, text: "", confidence: 0, lines: 0) }
  let observations = (request.results ?? []).sorted {
    // Top-to-bottom, then left-to-right (Vision's origin is bottom-left).
    abs($0.boundingBox.midY - $1.boundingBox.midY) > 0.01 ? $0.boundingBox.midY > $1.boundingBox.midY : $0.boundingBox.minX < $1.boundingBox.minX
  }
  var lines: [String] = []
  var weighted = 0.0
  var chars = 0
  for o in observations {
    guard let c = o.topCandidates(1).first else { continue }
    lines.append(c.string)
    weighted += Double(c.confidence) * Double(c.string.count)
    chars += c.string.count
  }
  return PageResult(page: page, text: lines.joined(separator: "\n"), confidence: chars > 0 ? weighted / Double(chars) : 0, lines: lines.count)
}

func render(_ page: PDFPage, scale: CGFloat = 2.5) -> CGImage? {
  let box = page.bounds(for: .mediaBox)
  let w = Int(box.width * scale), h = Int(box.height * scale)
  guard w > 0, h > 0, let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return nil }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.scaleBy(x: scale, y: scale)
  page.draw(with: .mediaBox, to: ctx)
  return ctx.makeImage()
}

let args = CommandLine.arguments
guard args.count >= 2 else {
  FileHandle.standardError.write("usage: studyos-ocr <file> [all|1,2,3]\n".data(using: .utf8)!)
  exit(2)
}
let url = URL(fileURLWithPath: args[1])
let wanted: Set<Int>? = (args.count >= 3 && args[2] != "all") ? Set(args[2].split(separator: ",").compactMap { Int($0) }) : nil

if url.pathExtension.lowercased() == "pdf" {
  guard let doc = PDFDocument(url: url) else { exit(3) }
  for i in 0..<doc.pageCount {
    let n = i + 1
    if let w = wanted, !w.contains(n) { continue }
    autoreleasepool {
      if let p = doc.page(at: i), let img = render(p) { emit(recognize(img, page: n)) }
      else { emit(PageResult(page: n, text: "", confidence: 0, lines: 0)) }
    }
  }
} else {
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, [kCGImageSourceShouldAllowFloat: false] as CFDictionary)
  else { exit(3) }
  emit(recognize(img, page: 1))
}
