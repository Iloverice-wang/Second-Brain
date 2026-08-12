import AppKit
import Foundation
import Vision

struct RecognizedLine: Codable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct OcrResult: Codable {
    let text: String
    let lines: [RecognizedLine]
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

guard CommandLine.arguments.count == 2 else {
    fail("Usage: zhiji-ocr <image-path>")
}

let imagePath = CommandLine.arguments[1]
guard let image = NSImage(contentsOfFile: imagePath) else {
    fail("Cannot load image: \(imagePath)")
}

var proposedRect = NSRect(origin: .zero, size: image.size)
guard let cgImage = image.cgImage(forProposedRect: &proposedRect, context: nil, hints: nil) else {
    fail("Cannot convert image to CGImage")
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true

if let supported = try? request.supportedRecognitionLanguages() {
    let preferred = ["zh-Hans", "zh-Hant", "en-US"].filter { supported.contains($0) }
    if !preferred.isEmpty {
        request.recognitionLanguages = preferred
    }
}

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fail("Vision OCR failed: \(error.localizedDescription)")
}

let observations = request.results ?? []
let lines = observations.compactMap { observation -> RecognizedLine? in
    guard let candidate = observation.topCandidates(1).first else { return nil }
    let box = observation.boundingBox
    return RecognizedLine(
        text: candidate.string,
        confidence: candidate.confidence,
        x: box.origin.x,
        y: box.origin.y,
        width: box.size.width,
        height: box.size.height
    )
}.sorted {
    let rowDifference = abs($0.y - $1.y)
    if rowDifference > 0.015 { return $0.y > $1.y }
    return $0.x < $1.x
}

let result = OcrResult(text: lines.map(\.text).joined(separator: "\n"), lines: lines)
let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]

do {
    let data = try encoder.encode(result)
    FileHandle.standardOutput.write(data)
} catch {
    fail("Cannot encode OCR output: \(error.localizedDescription)")
}
