import Foundation
import Speech

private struct SpeechPayload: Codable {
  let ok: Bool
  let text: String?
  let code: String?
  let error: String?
}

private let completionLock = NSLock()
private var completed = false
private var recognitionTask: SFSpeechRecognitionTask?

private func finish(_ payload: SpeechPayload, status: Int32) -> Never {
  completionLock.lock()
  if completed {
    completionLock.unlock()
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
    exit(status)
  }
  completed = true
  completionLock.unlock()

  let encoder = JSONEncoder()
  if let data = try? encoder.encode(payload), let json = String(data: data, encoding: .utf8) {
    FileHandle.standardOutput.write(Data(json.utf8))
    FileHandle.standardOutput.write(Data("\n".utf8))
  }
  fflush(stdout)
  exit(status)
}

private func fail(_ code: String, _ message: String) -> Never {
  finish(SpeechPayload(ok: false, text: nil, code: code, error: message), status: 1)
}

guard CommandLine.arguments.count >= 2 else {
  fail("usage", "缺少录音文件")
}

let audioURL = URL(fileURLWithPath: CommandLine.arguments[1])
let localeIdentifier = CommandLine.arguments.count >= 3 ? CommandLine.arguments[2] : "zh-CN"

guard FileManager.default.fileExists(atPath: audioURL.path) else {
  fail("missing-audio", "录音文件不存在")
}

SFSpeechRecognizer.requestAuthorization { status in
  guard status == .authorized else {
    let code = status == .denied || status == .restricted ? "speech-denied" : "speech-unavailable"
    fail(code, "macOS 未授予语音识别权限")
  }

  guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeIdentifier)) else {
    fail("speech-unavailable", "当前语言的语音识别不可用")
  }

  let request = SFSpeechURLRecognitionRequest(url: audioURL)
  request.shouldReportPartialResults = false
  request.taskHint = .dictation
  request.contextualStrings = [
    "Transformer", "Attention", "token", "CUDA", "CUDA Graph", "vLLM",
    "DeepSeek", "DeepSpark", "DFlash", "MoE", "speculative decoding",
    "投机解码", "推测解码", "视觉语言动作模型"
  ]
  if recognizer.supportsOnDeviceRecognition {
    request.requiresOnDeviceRecognition = true
  }
  if #available(macOS 13.0, *) {
    request.addsPunctuation = true
  }

  var latestText = ""
  recognitionTask = recognizer.recognitionTask(with: request) { result, error in
    if let result {
      latestText = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
      if result.isFinal {
        guard !latestText.isEmpty else { fail("no-speech", "没有识别到清晰语音") }
        finish(SpeechPayload(ok: true, text: latestText, code: nil, error: nil), status: 0)
      }
    }
    if let error {
      if !latestText.isEmpty {
        finish(SpeechPayload(ok: true, text: latestText, code: nil, error: nil), status: 0)
      }
      fail("recognition-failed", error.localizedDescription)
    }
  }
}

RunLoop.main.run()
