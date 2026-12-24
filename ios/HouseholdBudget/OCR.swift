import UIKit
import Vision

/// Reads text off a receipt photo on the phone (Apple Vision; nothing leaves the device).
enum OCR {
    /// Lines of text, top to bottom. Words at the same height are joined, so
    /// "BANANAS" on the left and "1.82" on the right become one line.
    /// Arabic is read automatically: a receipt is read the usual way (English and French) first, and
    /// read again with Arabic (iOS 18 and later) when much of it didn't read or no total was found.
    /// The two can't be read in one pass, since Arabic replaces French. Whichever result found a total
    /// and more items wins. People who pay in a currency where receipts are often in Arabic get the
    /// Arabic reading first.
    static func lines(in image: UIImage) async throws -> [String] {
        guard let cg = image.cgImage else { return [] }
        let o = image.cgOrientation
        let usual = ["en-US", "fr-CA"], arabic = ["ar-SA", "en-US"]
        guard arabicAvailable else { return group(try read(cg, o, usual).map { ($0.box, $0.text) }) }
        let firstLangs = Api.arabicCurrency ? arabic : usual
        let first = try read(cg, o, firstLangs)
        let firstLines = group(first.map { ($0.box, $0.text) })
        let firstParsed = ReceiptParser.parse(lines: firstLines)
        let weak = first.isEmpty ? 1.0 : Double(first.filter { $0.confidence < 0.4 }.count) / Double(first.count)
        guard firstParsed.total == nil || weak > 0.25 else { return firstLines }
        let second = try read(cg, o, firstLangs == usual ? arabic : usual)
        let secondLines = group(second.map { ($0.box, $0.text) })
        return better(secondLines, than: firstLines, ReceiptParser.parse(lines: secondLines), firstParsed) ? secondLines : firstLines
    }

    /// Prefer the reading that found a total, then the one with more items.
    static func better(_ a: [String], than b: [String], _ pa: ParsedReceipt, _ pb: ParsedReceipt) -> Bool {
        if (pa.total != nil) != (pb.total != nil) { return pa.total != nil }
        return pa.items.count > pb.items.count
    }

    static var arabicAvailable: Bool {
        let r = VNRecognizeTextRequest(); r.recognitionLevel = .accurate
        return (try? r.supportedRecognitionLanguages())?.contains("ar-SA") ?? false
    }

    private static func read(_ cg: CGImage, _ orientation: CGImagePropertyOrientation, _ langs: [String]) throws -> [(box: CGRect, text: String, confidence: Float)] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false // item codes and abbreviations aren't words
        request.recognitionLanguages = langs
        try VNImageRequestHandler(cgImage: cg, orientation: orientation).perform([request])
        return (request.results ?? []).compactMap { o in
            guard let t = o.topCandidates(1).first else { return nil }
            return (o.boundingBox, t.string, t.confidence)
        }
    }

    /// Vision boxes are 0...1 with y measured from the bottom.
    static func group(_ obs: [(box: CGRect, text: String)]) -> [String] {
        let sorted = obs.sorted { $0.box.midY > $1.box.midY }
        var rows: [[(box: CGRect, text: String)]] = []
        for o in sorted {
            if let last = rows.last, let ref = last.first,
               abs(ref.box.midY - o.box.midY) < max(ref.box.height, o.box.height) * 0.55 {
                rows[rows.count - 1].append(o)
            } else {
                rows.append([o])
            }
        }
        return rows.map { $0.sorted { $0.box.minX < $1.box.minX }.map(\.text).joined(separator: "  ") }
    }
}

extension UIImage {
    var cgOrientation: CGImagePropertyOrientation {
        switch imageOrientation {
        case .up: return .up
        case .down: return .down
        case .left: return .left
        case .right: return .right
        case .upMirrored: return .upMirrored
        case .downMirrored: return .downMirrored
        case .leftMirrored: return .leftMirrored
        case .rightMirrored: return .rightMirrored
        @unknown default: return .up
        }
    }

    /// Smaller JPEG for upload (receipts stay readable at 2000px).
    func uploadJPEG(maxSide: CGFloat = 2000) -> Data? {
        let s = min(1, maxSide / max(size.width, size.height))
        let target = CGSize(width: size.width * s, height: size.height * s)
        let img = UIGraphicsImageRenderer(size: target).image { _ in draw(in: CGRect(origin: .zero, size: target)) }
        return img.jpegData(compressionQuality: 0.8)
    }

    /// Stack several scanned pages (a long receipt) into one image.
    static func stacked(_ pages: [UIImage]) -> UIImage? {
        guard let first = pages.first else { return nil }
        if pages.count == 1 { return first }
        let width = pages.map(\.size.width).max() ?? first.size.width
        let height = pages.reduce(0) { $0 + $1.size.height * width / $1.size.width }
        return UIGraphicsImageRenderer(size: CGSize(width: width, height: height)).image { _ in
            var y: CGFloat = 0
            for p in pages { let h = p.size.height * width / p.size.width; p.draw(in: CGRect(x: 0, y: y, width: width, height: h)); y += h }
        }
    }
}
