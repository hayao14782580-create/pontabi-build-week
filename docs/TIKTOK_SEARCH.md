# TikTok検索システム — 実装ガイド

> **現状：未使用。** 方法の記録として残している。Cookie を配る `tiktok-session` 関数は削除した。
> 再開する場合も、Cookie をアプリに渡さないこと（受け取った人は誰でもそのアカウントを使える）。

## 概要

アプリ内でTikTok動画をキーワード検索し、動画からスポットを抽出・保存する機能。
外部API不要、自社完結。

## アーキテクチャ

```
ユーザー検索入力
  ↓
隠しWebView（TikTokホームページを事前ロード + 捨てアカcookie注入 → ログイン済みセッション）
  ↓ JS注入
TikTok内部API: /api/search/general/full/?keyword=...
  ↓ fetch（WebView内から、ユーザーのIP + 捨てアカのcookie）
検索結果JSON（動画ID, タイトル, サムネ, 再生数, 動画URL）
  ↓ postMessage
React Native カスタムUI（2カラムカードグリッド）
  ↓ Import Spotsタップ
/import 確認画面 → analyzeUrl() → oEmbed → Gemini → Places API → スポット保存
```

## なぜこの方法でうまくいくか

### 問題: TikTokのBot対策

TikTokは以下をチェックしてBotを弾く：
1. **IP** — データセンターIP（AWS/GCP等）は即ブロック
2. **msToken / X-Bogus** — リクエスト署名。TikTokのJS内でしか生成できない
3. **Cookie** — セッションcookie必須。未ログインだと一部キーワードで結果が返らない

### 解決: ユーザーのデバイス + 捨てアカcookie

- **IP**: ユーザーのスマホ = 住宅IP → ブロックされない
- **msToken**: 隠しWebViewがTikTokのJSを実行 → 自動生成
- **Cookie**: Edge Functionから捨てアカのcookieを取得 → WebViewに注入 → ログイン済みセッションとして機能

### Edge Functionではダメな理由

Supabase Edge Function = Deno Deploy = データセンターIP → TikTokが即ブロック。

### 未ログインだと一部キーワードで結果が返らない理由

`/api/search/general/full/` は未ログインだと一部のキーワード（例:「東京観光」）で
`search_nil_info` を返し結果0件になる。ログイン済みcookieがあれば全キーワード通る。

## Cookie管理システム

### 必要なcookie

| Cookie名 | 説明 |
|----------|------|
| `sessionid` | メインセッションID |
| `sid_tt` | セッションID（別形式） |
| `uid_tt` | ユーザーID |
| `sid_guard` | セッションガード（有効期限情報含む） |
| `tt_chain_token` | チェーントークン |
| `msToken` | リクエスト署名トークン |
| `tt_csrf_token` | CSRFトークン |
| `passport_csrf_token` | パスポートCSRFトークン |

### アカウント運用

```
捨てアカ10個（全て日本語設定）
  ↓
Edge Function (tiktok-session) が環境変数からcookieを取得
  ↓ ラウンドロビンで1つ選択
アプリに配布 → WebViewに注入
```

**環境変数の命名規則:**
```
TIKTOK_COOKIES_JP_0='{"sessionid":"...","sid_tt":"...",...}'
TIKTOK_COOKIES_JP_1='{"sessionid":"...","sid_tt":"...",...}'
...
TIKTOK_COOKIES_EN_0='{"sessionid":"...","sid_tt":"...",...}'  ← 海外展開時
```

### 言語別cookie配布

ユーザーの端末言語に合わせて対応する地域のアカウントcookieを配布する。
アプリ側で `i18n.language` を取得し、Edge Functionに渡す。

```
端末言語: ja → TIKTOK_COOKIES_JP_* から選択
端末言語: en → TIKTOK_COOKIES_EN_* から選択
端末言語: ko → TIKTOK_COOKIES_KR_* から選択
```

初期は日本語アカウント10個のみ。海外展開時に他言語を追加。

### cookie更新の自動化

```
VPS ($5/月, DigitalOcean推奨)
  → cronで月1回実行
  → Playwright（ヘッドレスブラウザ）が各アカウントでTikTokにログイン
  → cookie取得
  → Supabase DBまたは環境変数に保存
  → captchaが出たら2Captcha等で自動突破（$1-3/1000回）
```

**年間コスト: VPS $60 + captcha ~$1 = 約$61/年**

### BANリスク

**ほぼない。理由：**
- VPSからのアクセスはログイン（cookie取得）のみ、月1回
- 検索APIはユーザーのスマホIPから叩く。アカウントのIPからは叩かない
- TikTokから見ると各ユーザーのIPから個別リクエスト → 普通のユーザーと区別つかない
- 10個あれば1個BANされても9個で継続

### cookie取得手順（手動）

1. ブラウザで https://www.tiktok.com にログイン
2. 開発者ツール → Application → Cookies → tiktok.com
3. 上記8つのcookieの値をコピー
4. JSON形式にまとめて環境変数に設定

## 動画再生

### 問題: TikTokの動画をUI無しで再生したい

| 方法 | 結果 |
|------|------|
| WebView + embed player (`/player/v1/`) | 動画再生されるがTikTokのUI（♡💬等）が消せない |
| WebView + HTML5 `<video>` + CDN URL | CDNがWebViewからのアクセスを拒否（Refererなし） |
| **expo-video (AVPlayer) + Refererヘッダー** | **動画のみ再生、TikTok UI一切なし** |

### 現状

expo-videoでRefererヘッダー付きで再生可能だが、一部のCDN URLでアクセス拒否される場合あり。
現在は動画再生を無効化中。サムネ+Import Spotsのみ。

## 検索API仕様

### エンドポイント
```
/api/search/general/full/
```
※ `/api/search/item/full/` は動画専用だがWebViewからだと "string did not match expected pattern" エラー

### パラメータ
```
keyword: 検索キーワード
offset: 0
count: 30
search_source: normal_search
search_id: タイムスタンプベースの32文字ID
from_page: search
web_search_code: {"tiktok":{"client_params_x":{"search_engine":{...}},"search_server":{}}}
region: JP（APIパラメータとしては効果薄、アカウントの地域設定が優先）
language: ja
```

### レスポンス

`data` 配列に動画・ユーザー・ハッシュタグが混在。
type=1 が動画。パース時に `item.id` と `item.video` を持つものだけ抽出。

### ページネーション

`has_more` と `cursor` が返るが、`/api/search/general/full/` は
count=30で要求すると動画以外（ユーザー等）も含めて30件分返して
has_more=falseになる。TikTok本家Webでも追加読み込みはない。

## 必要なパッケージ

```
expo-video          — ネイティブ動画再生（AVPlayer）※現在無効化中
react-native-webview — 隠しWebView（TikTokセッション管理+検索API呼び出し）
```

※ expo-video はネイティブモジュールのため Expo Go では動かない。`npx expo run:ios` が必要。

## 注意事項

- TikTokの内部API仕様は予告なく変わる可能性がある
- 隠しWebViewのcookieを他のWebViewと競合させない
  - カード内の動画再生WebViewに `sharedCookiesEnabled` を付けると検索用WebViewのセッションが壊れる
- CDN URLは署名付きで有効期限がある（数時間程度）
- WebViewのsourceを `robots.txt` にするとTikTokのJSが動かずtoken生成されない → ホームページを使う
- `mediaPlaybackRequiresUserAction` + `opacity: 0` で隠しWebViewの動画フラッシュを防止
- 捨てアカのコンテンツ言語設定がJPでないと、JPユーザー向け結果が出ない
