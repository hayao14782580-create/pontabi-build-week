# 本番セットアップ手順

## 1. Edge Functions シークレット（設定済み）

```bash
supabase secrets set GOOGLE_PLACES_API_KEY=<YOUR_GOOGLE_PLACES_API_KEY>
supabase secrets set GEMINI_API_KEY=<YOUR_GEMINI_API_KEY>
```

> ⚠️ 以前このファイルには実キーが平文で記載されていた。値はプレースホルダに置換済みだが
> **Git 履歴には残る**。当該キーは無効化・ローテーションすること（Google Cloud / AI Studio でリボーク→再発行→`supabase secrets set` で再設定）。

## 2. Edge Functions デプロイ（設定済み）

```bash
supabase functions deploy places-search places-details places-photo gemini-extract gemini-extract-image gemini-translate gemini-plan
```

`tiktok-session` は削除済み（保存した TikTok の Cookie を、匿名を含む全ログインユーザーに返していたため）。
過去にデプロイした環境では、関数とシークレットも消すこと：

```bash
supabase functions delete tiktok-session
supabase secrets list   # TIKTOK_COOKIES で始まる名前を確認し、supabase secrets unset <名前> で消す
```

すべての Edge Function は authenticated ロールの JWT を必須にする（`verifyAuth` で
`role === 'authenticated'` を検証）。クライアントは起動時の匿名サインインで得たトークンを
`Authorization: Bearer <token>` で送る（`places-photo` は expo-image の `source.headers` 経由）。

## 3. RLS マイグレーション（設定済み）

```bash
supabase db push
```

## 4. Auth プロバイダー設定（要手動）

### 匿名サインイン（必須）
アプリは起動時に `signInAnonymously()` を実行し、全ユーザーが authenticated JWT を持つ前提。
- Dashboard → Authentication → Sign In / Providers → **Anonymous** を有効化
  （またはローカルは `supabase/config.toml` の `enable_anonymous_sign_ins = true`）
- 有効化しないと全 Edge Function が 401 を返す。


### Apple Sign-In
1. [Supabase Dashboard](https://supabase.com/dashboard/project/dggztrwpxyllnfxwkpyj/auth/providers) を開く
2. Apple プロバイダーを有効化
3. Apple Developer Console で:
   - Services IDs を作成（`com.pontabi.app` のSign In with Apple有効化）
   - Secret Key (.p8) を生成
4. Supabase に Secret Key, Team ID, Key ID, Service ID を設定

### Google Sign-In
1. [Google Cloud Console](https://console.cloud.google.com/) でOAuth 2.0 Client ID作成
   - iOS: バンドルID `com.pontabi.app`
   - Web: Supabase callback URL `https://dggztrwpxyllnfxwkpyj.supabase.co/auth/v1/callback`
2. Supabase Dashboard → Google プロバイダーを有効化
3. Client ID と Client Secret を設定
4. `.env` に追加:
   ```
   EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=<Web Client IDをここに>
   ```

## 5. ビルド

Auth パッケージはネイティブモジュールを含むため、dev build が必要:
```bash
npx expo prebuild
npx expo run:ios
```

## セキュリティ構成

| 項目 | 状態 |
|------|------|
| APIキーサーバーサイド | ✅ Edge Functions |
| JWT検証 | ✅ verifyAuth() |
| RLS | ✅ auth-aware policies |
| Auth (Apple/Google) | ⚠️ ダッシュボード設定必要 |
| 写真バケット | ✅ 読み取り公開・書き込み認証必須 |
| .env | ✅ .gitignore済み |
| EXPO_PUBLIC_ | ✅ Supabase URLとAnon keyのみ（公開設計） |
