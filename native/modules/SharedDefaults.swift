import Foundation
import React

/// Thin bridge to read/write App Group UserDefaults from JS.
/// Used by shareQueue.ts to drain URLs saved by the Share Extension.
@objc(SharedDefaults)
class SharedDefaults: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool { false }

  /// Read a string value from App Group UserDefaults.
  @objc func getString(
    _ suiteName: String,
    key: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let defaults = UserDefaults(suiteName: suiteName) else {
      resolve(nil)
      return
    }
    // The share extension stores a [String] array; serialize as JSON for JS.
    if let arr = defaults.stringArray(forKey: key) {
      if let data = try? JSONSerialization.data(withJSONObject: arr),
         let json = String(data: data, encoding: .utf8) {
        resolve(json)
      } else {
        resolve(nil)
      }
    } else {
      resolve(nil)
    }
  }

  /// Write a JSON-encoded string array to App Group UserDefaults.
  @objc func setString(
    _ suiteName: String,
    key: String,
    value: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let defaults = UserDefaults(suiteName: suiteName) else {
      resolve(nil)
      return
    }
    if let data = value.data(using: .utf8),
       let array = try? JSONSerialization.jsonObject(with: data) as? [String] {
      defaults.set(array, forKey: key)
      defaults.synchronize()
    }
    resolve(nil)
  }

  /// Remove a key from App Group UserDefaults (drain the queue).
  @objc func remove(
    _ suiteName: String,
    key: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let defaults = UserDefaults(suiteName: suiteName)
    defaults?.removeObject(forKey: key)
    defaults?.synchronize()
    resolve(nil)
  }
}
