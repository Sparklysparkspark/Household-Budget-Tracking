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
        guard arabicAvailable else { return group(try read(cg, o, usual)) }
        let firstLangs = Api.arabicCurrency ? arabic : usual
        let first = try read(cg, o, firstLangs)
        let firstLines = group(first)
        let firstParsed = ReceiptParser.parse(lines: firstLines)
        let weak = first.isEmpty ? 1.0 : Double(first.filter { $0.confidence < 0.4 }.count) / Double(first.count)
        guard firstParsed.total == nil || weak > 0.25 else { return firstLines }
        let second = try read(cg, o, firstLangs == usual ? arabic : usual)
        let secondLines = group(second)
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

    private static func read(_ cg: CGImage, _ orientation: CGImagePropertyOrientation, _ langs: [String]) throws -> [Piece] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false // item codes and abbreviations aren't words
        request.recognitionLanguages = langs
        try VNImageRequestHandler(cgImage: cg, orientation: orientation).perform([request])
        return (request.results ?? []).compactMap { o in
            guard let t = o.topCandidates(1).first else { return nil }
            // the slope of this piece of text, from its corners (a tilted receipt tilts every line)
            let w = o.topRight.x - o.topLeft.x
            return Piece(box: o.boundingBox, text: t.string, confidence: t.confidence, slope: w > 0 ? (o.topRight.y - o.topLeft.y) / w : 0)
        }
    }

    struct Piece { var box: CGRect; var text: String; var confidence: Float = 1; var slope: CGFloat = 0 }

    /// Pieces of text into lines, top to bottom. Vision boxes are 0...1 with y measured from the bottom.
    /// Each piece is linked to the piece just left of it on the same line, matched on the bottom of the
    /// text (the line letters sit on). A curled receipt drifts: the name, barcode and price of one line can
    /// each sit a little lower than the last, adding up to nearly a whole line across. That drift is about
    /// the same for neighbouring lines, so it's found by a vote of the pieces nearby and allowed for.
    /// A tilted photo is straightened first, by the typical slope of the longer pieces. A curl isn't a
    /// tilt, though, and straightening one can shift every price a line, so the receipt is also read as
    /// it is, and that reading is kept when only it adds up to the total.
    static func group(_ pieces: [Piece]) -> [String] {
        guard !pieces.isEmpty else { return [] }
        let slopes = pieces.filter { $0.box.width > 0.15 && abs($0.slope) < 0.2 }.map(\.slope).sorted()
        let tilt = slopes.isEmpty ? 0 : slopes[slopes.count / 2]
        let straightened = group(pieces, tilt: tilt)
        guard tilt != 0 else { return straightened }
        let asIs = group(pieces, tilt: 0)
        return addsUp(asIs) && !addsUp(straightened) ? asIs : straightened
    }

    /// The items and tax come to the total.
    static func addsUp(_ lines: [String]) -> Bool {
        let r = ReceiptParser.parse(lines: lines)
        guard let total = r.total, !r.items.isEmpty else { return false }
        return abs(r.items.reduce(0) { $0 + $1.amount } + r.taxes.reduce(0) { $0 + $1.amount } - total) < 0.015
    }

    private static func group(_ pieces: [Piece], tilt: CGFloat) -> [String] {
        let level = pieces.map { $0.box.minY - tilt * ($0.box.midX - 0.5) }
        // how far apart lines are: from pieces stacked in the same column (a curled name's box is
        // stretched tall, but the spacing holds)
        let spacing: [CGFloat] = pieces.indices.compactMap { a in
            let below = pieces.indices.filter { b in
                level[b] < level[a] && min(pieces[a].box.maxX, pieces[b].box.maxX) - max(pieces[a].box.minX, pieces[b].box.minX)
                    > 0.5 * min(pieces[a].box.width, pieces[b].box.width)
            }
            return below.map { level[a] - level[$0] }.min()
        }.sorted()
        let heights = pieces.map(\.box.height).sorted()
        let lineHeight = spacing.isEmpty ? heights[heights.count / 2] : min(spacing[spacing.count / 2], heights[heights.count / 2])
        let isLeft = { (l: Int, r: Int) in pieces[l].box.maxX <= pieces[r].box.minX + 0.02 && pieces[l].box.midX < pieces[r].box.midX }

        // pieces on the left that could share a line with each piece
        let gaps: [[(left: Int, gap: CGFloat)]] = pieces.indices.map { r in
            pieces.indices.filter { isLeft($0, r) && abs(level[$0] - level[r]) < lineHeight * 1.5 }.map { ($0, level[$0] - level[r]) }
        }
        // the drift shared by the most links nearby. Pairing every line with the one below is consistent
        // too, so a vote counts for less the further it is from no drift at all.
        let nearest: [[CGFloat]] = gaps.map { g in
            guard let edge = g.map({ pieces[$0.left].box.maxX }).max() else { return [] }
            return g.filter { pieces[$0.left].box.maxX >= edge - 0.1 }.map(\.gap)
        }
        let drift: [CGFloat] = pieces.indices.map { r in
            let local = pieces.indices.filter { abs(level[$0] - level[r]) < lineHeight * 3 }.flatMap { nearest[$0] }
            var best: (score: CGFloat, gap: CGFloat) = (0, 0)
            for g in local {
                let votes = CGFloat(local.filter { abs($0 - g) < lineHeight * 0.25 }.count)
                let score = votes * exp(-pow(g / (lineHeight * 0.5), 2))
                if score > best.score { best = (score, g) }
            }
            let agree = local.filter { abs($0 - best.gap) < lineHeight * 0.25 }.sorted()
            return agree.isEmpty ? 0 : agree[agree.count / 2]
        }
        // keep the close matches, and of those only the nearest column (a price joins its barcode, not the name past it)
        var links: [(left: Int, right: Int, miss: CGFloat)] = []
        for r in pieces.indices {
            let close = gaps[r].filter { abs($0.gap - drift[r]) < lineHeight * 0.5 }
            for c in close where !close.contains(where: { $0.left != c.left && isLeft(c.left, $0.left) }) {
                links.append((c.left, r, abs(c.gap - drift[r])))
            }
        }
        var leftOf = [Int?](repeating: nil, count: pieces.count), rightOf = leftOf
        for l in links.sorted(by: { $0.miss < $1.miss }) where leftOf[l.right] == nil && rightOf[l.left] == nil {
            leftOf[l.right] = l.left
            rightOf[l.left] = l.right
        }
        var rows: [[Int]] = []
        for start in pieces.indices where leftOf[start] == nil {
            var row = [start]
            while let next = rightOf[row.last!] { row.append(next) }
            rows.append(row)
        }
        return rows.sorted { level[$0[0]] > level[$1[0]] }.map { $0.map { pieces[$0].text }.joined(separator: "  ") }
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
