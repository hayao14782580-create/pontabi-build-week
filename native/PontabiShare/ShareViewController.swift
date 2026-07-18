import UIKit
import UniformTypeIdentifiers

/// Minimal Share Extension that queues shared URLs into App Group UserDefaults
/// and dismisses immediately — the main app is NOT launched.
/// When the user next opens Pontabi, the queued URLs are batch-processed.
@objc(ShareViewController)
class ShareViewController: UIViewController {

  private let appGroupId = "group.com.pontabi.app"
  private let queueKey = "pontabi.shareQueue"

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    handleShare()
  }

  private func handleShare() {
    guard let items = extensionContext?.inputItems as? [NSExtensionItem] else {
      close()
      return
    }

    let group = DispatchGroup()
    var urls: [String] = []

    for item in items {
      guard let attachments = item.attachments else { continue }
      for provider in attachments {
        // Try URL first (Instagram/TikTok share as URL)
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          group.enter()
          provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { data, _ in
            if let url = data as? URL {
              urls.append(url.absoluteString)
            } else if let urlData = data as? Data, let url = URL(dataRepresentation: urlData, relativeTo: nil) {
              urls.append(url.absoluteString)
            }
            group.leave()
          }
        }
        // Also try plain text (some apps share as text containing a URL)
        else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          group.enter()
          provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { data, _ in
            if let text = data as? String, text.hasPrefix("http") {
              urls.append(text)
            }
            group.leave()
          }
        }
      }
    }

    group.notify(queue: .main) { [weak self] in
      guard let self = self else { return }
      if !urls.isEmpty {
        self.enqueue(urls: urls)
        self.showSuccess(count: urls.count)
      } else {
        self.close()
      }
    }
  }

  /// Append URLs to the App Group queue (JSON array of strings).
  private func enqueue(urls: [String]) {
    guard let defaults = UserDefaults(suiteName: appGroupId) else { return }
    var queue = defaults.stringArray(forKey: queueKey) ?? []
    queue.append(contentsOf: urls)
    defaults.set(queue, forKey: queueKey)
    defaults.synchronize()
  }

  /// Show a brief "✓ Saved" overlay, then dismiss back to the source app.
  private func showSuccess(count: Int) {
    let check = UILabel()
    check.text = "✓"
    check.font = .systemFont(ofSize: 48, weight: .semibold)
    check.textColor = UIColor(red: 0.73, green: 0.31, blue: 0.22, alpha: 1) // brand primary
    check.textAlignment = .center

    let label = UILabel()
    label.text = count == 1 ? "保存しました" : "\(count)件 保存しました"
    label.font = .systemFont(ofSize: 15, weight: .medium)
    label.textColor = .secondaryLabel
    label.textAlignment = .center

    let stack = UIStackView(arrangedSubviews: [check, label])
    stack.axis = .vertical
    stack.spacing = 4
    stack.alignment = .center
    stack.translatesAutoresizingMaskIntoConstraints = false

    let card = UIView()
    card.backgroundColor = .systemBackground
    card.layer.cornerRadius = 20
    card.layer.shadowColor = UIColor.black.cgColor
    card.layer.shadowOpacity = 0.15
    card.layer.shadowRadius = 12
    card.layer.shadowOffset = CGSize(width: 0, height: 4)
    card.translatesAutoresizingMaskIntoConstraints = false
    card.addSubview(stack)

    view.addSubview(card)
    NSLayoutConstraint.activate([
      card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      card.widthAnchor.constraint(equalToConstant: 200),
      card.heightAnchor.constraint(equalToConstant: 120),
      stack.centerXAnchor.constraint(equalTo: card.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: card.centerYAnchor),
    ])

    // Auto-dismiss after 0.8s
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
      self?.close()
    }
  }

  private func close() {
    extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
  }
}
