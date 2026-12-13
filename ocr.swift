import Foundation
import Vision
import ImageIO

// Orient camera photos before recognizing text. Keep individual boxes for tables.
guard CommandLine.arguments.count == 2,
      let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
         kCGImageSourceCreateThumbnailFromImageAlways: true,
         kCGImageSourceCreateThumbnailWithTransform: true,
         kCGImageSourceThumbnailMaxPixelSize: 2800
      ] as CFDictionary) else { exit(2) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans","en-US"]
request.usesLanguageCorrection = true
request.customWords = ["手擀面","西红柿","细面","土豆","斤","鸡蛋"]
try VNImageRequestHandler(cgImage: image).perform([request])
let boxes:[[String:Any]] = (request.results ?? []).compactMap { observation in
    guard let res = observation.topCandidates(1).first else { return nil }
    let rect = observation.boundingBox
    return ["x":rect.minX,"y":1-rect.midY,"h":rect.height,"text":res.string,"score":res.confidence]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: boxes))
