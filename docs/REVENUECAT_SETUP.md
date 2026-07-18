# RevenueCat 課金セットアップ手順（Pontabi / iOS）

このドキュメントは、Pontabi に組み込んだ RevenueCat サブスクリプション課金を
実際に動かすためにダッシュボード / App Store Connect 側で必要な手動作業をまとめたものです。
コード側の実装は完了しているので、ここに書かれた ID を設定すればそのまま動きます。

---

## 0. 前提となる ID 契約（コードと一致させる）

コードは以下の ID を前提に動きます。**必ずこの通りに設定してください。**

### Entitlement ID（RevenueCat → Entitlements）

| Entitlement ID | 付与されるプラン | 月間上限 |
| --- | --- | --- |
| `premium` | Premium | 加入時点から広告なしで場所の保存100件追加 / 旅作成15個追加 |
| `premium_plus` | Premium+ | 場所の保存 / 旅作成ともに無制限 |

### Package Identifier（RevenueCat → Offerings の current offering 内）

| Package Identifier | 対応する内容 |
| --- | --- |
| `premium_monthly` | Premium 月額 |
| `premium_annual` | Premium 年額 |
| `premium_plus_monthly` | Premium+ 月額 |
| `premium_plus_annual` | Premium+ 年額 |

> Package Identifier はコードの `packageIdFor(tier, period)`（`src/lib/purchases.ts`）が
> `${tier}_${period}` として組み立てるので、この命名を厳守してください。

### 推奨 Product ID（App Store Connect の商品）

RevenueCat の Product と App Store Connect のサブスク商品を紐付けます。
推奨する productId 命名（reverse-DNS）:

| productId | 価格（税込目安） |
| --- | --- |
| `com.pontabi.app.premium.monthly.v2` | ¥680 / 月 |
| `com.pontabi.app.premium.annual.v2` | ¥6,800 / 年 |
| `com.pontabi.app.premium_plus.monthly.v2` | ¥980 / 月 |
| `com.pontabi.app.premium_plus.annual.v2` | ¥9,800 / 年 |

> 旧商品IDは再利用しません。App Store Connectでは商品を削除しても同じIDを
> 再作成できないため、リリース用の4商品は上記`.v2`で統一します。

---

## 1. RevenueCat プロジェクト作成

1. https://app.revenuecat.com にログイン（無料枠あり）。
2. 「Create new project」→ プロジェクト名 `Pontabi`。

## 2. iOS アプリを登録

1. プロジェクト内で「Apps」→「+ New」→「App Store」を選択。
2. **App Bundle ID** に `com.pontabi.app` を入力（`app.json` の `ios.bundleIdentifier` と一致）。
3. **App Store Connect App-Specific Shared Secret** を入力
   （App Store Connect → App → App 情報 → App用共有シークレット で生成）。
4. 保存すると **Apple API Key（Public SDK Key）** が発行される。
   これが `EXPO_PUBLIC_REVENUECAT_IOS_KEY` に入る値（`appl_` で始まる）。

## 3. App Store Connect でサブスク商品を作成

1. App Store Connect →「App」→「収益化」→「サブスクリプション」。
2. **サブスクリプショングループ** を作成（例: `Pontabi Premium`）。
   - Premium と Premium+ を同一グループに入れると、ユーザーはアップ/ダウングレードできる。
3. 各商品を上記「推奨 Product ID」の通りに作成し、価格・表示名・審査用スクショを設定。
4. すべて「送信準備完了」ステータスにする（Sandbox テストには審査承認は不要）。

## 4. RevenueCat 側で Product / Entitlement / Offering を設定

### 4-1. Products
- 「Products」→「+ New」で App Store Connect の productId を 4 つとも登録
  （import 機能で自動取得も可）。

### 4-2. Entitlements
- 「Entitlements」→「+ New」で `premium` を作成し、
  `com.pontabi.app.premium.monthly.v2` と `com.pontabi.app.premium.annual.v2` の2商品をAttach。
- 同様に `premium_plus` を作成し、`premium_plus` の月額/年額 2 商品を Attach。

### 4-3. Offerings
- 「Offerings」→「+ New」→ Identifier は `default`（current にする）。
- この offering に **Package を 4 つ** 追加し、Identifier を上表の通りにする:
  - `premium_monthly` → `com.pontabi.app.premium.monthly.v2`
  - `premium_annual` → `com.pontabi.app.premium.annual.v2`
  - `premium_plus_monthly` → `com.pontabi.app.premium_plus.monthly.v2`
  - `premium_plus_annual` → `com.pontabi.app.premium_plus.annual.v2`
- この offering を **Make current** にする（コードは `offerings.current` を読む）。

> RevenueCatのプロジェクト、App、Entitlement、Offering自体は作り直し不要です。
> Productsへ新しい4商品を追加し、既存4 PackagesのProduct紐付けだけを`.v2`へ差し替えます。
> 旧商品に本番購入者が1人でもいる場合、旧Productは削除せず、対応するEntitlementへの
> Attachも残してください。Offeringの販売Packageだけを`.v2`へ差し替えることで、
> 新規購入は新商品、既存購入者の更新・復元は旧商品として両方を正しく扱えます。

### 4-4. Server authority（必須）

1. RevenueCatのSecret API keyをSupabaseへ`REVENUECAT_SECRET_API_KEY`として登録。
2. 推測困難なWebhook認証文字列を`REVENUECAT_WEBHOOK_AUTH`として登録。
3. RevenueCat Webhook URLを次に設定:
   `https://dggztrwpxyllnfxwkpyj.supabase.co/functions/v1/revenuecat-webhook`
4. WebhookのAuthorization headerに、2で登録した文字列と完全に同じ値を設定。

アプリは購入・復元・起動時にも`sync-revenuecat`で照合します。DBの利用枠判定は
クライアントが申告するプラン名を無視し、このサーバー記録だけを使用します。

### 4-5. AdMob SSV（必須）

両方のリワード広告ユニットでServer-side verification callback URLを設定:

`https://dggztrwpxyllnfxwkpyj.supabase.co/functions/v1/admob-ssv`

Supabase secretsには以下も登録します。

- `ADMOB_REWARDED_IMPORT_IOS_ID=ca-app-pub-7371980802169343/2741425979`
- `ADMOB_REWARDED_TRIP_IOS_ID=ca-app-pub-7371980802169343/7401203205`

SSV署名と一回限りのnonceが一致した広告だけ、+3保存または+1旅を付与します。

## 5. APIキーを .env に追加

`active/rhyme-jp/.env` に以下を追記:

```
EXPO_PUBLIC_REVENUECAT_IOS_KEY=appl_xxxxxxxxxxxxxxxxxxxxxxxx
```

> キーが未設定（空文字）の場合、購入レイヤーは安全に no-op になり、
> シミュレータや開発中でもクラッシュしません。paywall は config の
> フォールバック価格（¥680 等）を表示します。

## 6. iOS ネイティブ設定

- `react-native-purchases` は autolinking されます。ネイティブ反映には再ビルドが必要:
  ```
  npx expo prebuild -p ios
  npx expo run:ios
  ```
- Xcode の Target →「Signing & Capabilities」に **In-App Purchase** capability が
  無ければ追加する（StoreKit2 利用時も付けておくのが確実）。

## 7. Sandbox テスト手順

1. App Store Connect →「ユーザーとアクセス」→「Sandbox テスター」でテスト用 Apple ID を作成。
2. 実機の「設定」→「App Store」→ 一番下の「Sandbox アカウント」でサインイン
   （本番 Apple ID とは別。シミュレータでも StoreKit テストは可能だが実機推奨）。
3. `npx expo run:ios` でビルドしたアプリを起動し、Paywall を開く。
4. 実価格が表示されること（config フォールバックでなく App Store の価格）を確認。
5. 購入 → Sandbox の購入ダイアログ → 完了で自動的にプランが反映され paywall が閉じることを確認。
6. アプリ削除 → 再インストール →「購入を復元」で復元できることを確認。
7. RevenueCat ダッシュボードの「Customer History」でイベントが記録されているか確認。

---

## トラブルシューティング

- **価格が config のフォールバックのまま**: offering が current になっていない / 商品が
  App Store Connect で「送信準備完了」でない / API キー未設定。
- **購入直後にプランが反映されない**: Entitlement に商品が Attach されているか確認
  （コードは `entitlements.active.premium` / `.premium_plus` を見る）。
- **appUserID**: コードは Supabase の `auth.uid` を RevenueCat の appUserID に使う。
  匿名サインイン中でも uid が付くので、サインイン後も購入は同一ユーザーに紐付く。
