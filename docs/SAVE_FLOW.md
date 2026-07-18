# 保存フロー（リンク → 解析 → ピン）

Pontabi のコア機能。**SNS のリンクを貼った瞬間に場所を解析して地図にピンを立てる**。
このドキュメントは「設計」と「現在の実装」の両方を記載する。

---

## 1. 設計（2026-06-14 確定）

### 全体像
```
リンク送信 → その場で解析 → place_id 特定 → Supabase に保存 → 地図にピン反映
```

### レイテンシ予算
- ロード画面で耐えられるのは **〜10秒**。30秒は不可。
- `place_id` 一致（キャッシュヒット）なら即時。
- 重いのはリール解析の1ステップだけ。searchByText / fetchFields / 写真保存は数秒。
- **写真保存はピン表示をブロックしない**：座標が取れたら先にピンを落とし、写真は遅延で埋める。

### 二段解析（安い順）
1. ジオタグ
2. **キャプション / ハッシュタグ（文字）← 主経路（〜3-8秒）**
3. 音声文字起こし
4. 動画フレーム（映像）

→ **文字ベースを主経路にし、文字で取れない時だけ音声/動画にフォールバック**。
全件に動画解析（20-40秒）を課すのは禁止。

### 確認ステップ（option 2）＋ 自動スキップ
解析後いきなり地図反映せず「ここであってる？ 店名（住所）」を見せ、ユーザー確定後に保存。
ただし以下の **3条件を AND で全部満たす時だけ確認をスキップして即ピン**：

1. **固有名で取れている**（一般名詞「渋谷のカフェ」は NG）
2. **searchByText が1つに収束**（1位が2位を明確に引き離す。同名チェーン複数ヒットは NG → 確認へ）
3. **実在の単一地点**（`businessStatus = OPERATIONAL`、座標が点。地域レベル / 閉店は NG）

### なぜこの設計か
場所のない動画（コンサート誤入力等）から店を絞り出すと AI が嘘ピンをでっち上げる。
抽出に「場所なし / 該当なし」を信頼度付きで返す権利を与え、自信がなければピンを立てない。
**地図がゴミピンだらけになるのを防ぐのが最優先。**

- コンサート誤入力 → 条件1で弾かれ確認すら出ず「該当なし」へ。
- チェーン名（スタバ等）→ 条件1はクリアだが条件2で複数ヒット → 確認行き（取り違え多発ポイントなので正しい）。
- 閾値の厳しさ（1位だけ即決か、上位差をどれだけ要求するか）は実データを見て後で調整。

---

## 2. 現在の実装

### ステータス
- フロー全体（貼る → 解析 → 確認 → 保存 → ピン）は **実装済み**。
- **解析の中身だけがデモ**。Google Places / LLM / SNS キャプション取得のキーが未配備のため、
  curated な東京の結果を返すスタンドインを使っている。
- 既存 22 件は別の使い捨てスクリプトで投入したもの（このフロー経由ではない）。

### ファイル構成
| ファイル | 役割 |
|---|---|
| `src/lib/importSpot.ts` | 解析エンジン本体。`analyzeUrl()`（単一）＋ `analyzeText()`/`searchPlaces()`/`analyzeImage()`（複数候補）＋ **デモの `resolvePlace()` / `SPOT_POOL`** |
| `src/lib/supabase.ts` | `sbInsert()`（PostgREST へ upsert、`Prefer: resolution=merge-duplicates`） |
| `src/data/spots.ts` | `insertSpot()`（Spot → 行への round-trip マッピング） |
| `src/store/AppStore.tsx` | `addSpot()`（spots state へ prepend ＋ saved 化 ＋ Supabase 保存） |
| `app/(tabs)/add.tsx` | **Add Spots メニュー**（5枚：Social Search / Paste URL / Notes / Screenshots / Search Location） |
| `app/import.tsx` | 汎用インポート画面。`?mode=url\|notes\|search\|screenshots` で入力UIと解析関数を切替 |
| `src/i18n/locales/{ja,en}.json` | `import.*`（`import.menu.*` / `import.modes.*` 含む）の文言 |

### エントリーポイント（Add Spots メニュー）
`add.tsx` は5枚のカードメニュー。

| カード | 挙動 |
|---|---|
| Social Search | **TikTok を `Linking.openURL` で開くだけ**（アプリ内検索は作らない＝めんどいので） |
| Paste URL | `/import?mode=url` → `analyzeUrl()`（単一・確認/即ピン/該当なし） |
| Notes | `/import?mode=notes` → `analyzeText()`（複数候補・multi-select 保存） |
| Screenshots | `/import?mode=screenshots` → `analyzeImage()`（デモは fake uri。実装時は image-picker） |
| Search Location | `/import?mode=search` → `searchPlaces()`（複数候補・multi-select 保存） |

複数候補モードは候補リストを出し、チェックで選んだ分を一括 `addSpot`。
`analyzeText`/`searchPlaces`/`analyzeImage` は共通の `SPOT_POOL` から seed 付きで候補を返すデモ。
本番化時はこの3関数（＋ `resolvePlace`）を実 API に差し替えるだけ。

### 解析エンジン（`src/lib/importSpot.ts`）

`analyzeUrl(url)` の戻り値は3状態：

```ts
type AnalyzeResult =
  | { status: 'found';     source; candidate; alternatives; autoConfirm: boolean }
  | { status: 'ambiguous'; source; candidate; alternatives; autoConfirm: false }
  | { status: 'none';      source; message }
```

- `Candidate = Spot & { address: string; confidence: number }`
- `detectSource(url)` で instagram / tiktok / link を判定。
- **3条件の判定**は `analyzeUrl` 内：
  ```ts
  const properNoun  = ...; // 条件1: 固有名で取れた
  const converged   = ...; // 条件2: searchByText が1件に収束
  const singlePoint = ...; // 条件3: OPERATIONAL な単一地点
  const autoConfirm = properNoun && converged && singlePoint;
  ```
- チェーン（複数候補）は常に `ambiguous` → 確認カードで候補選択。

### デモプール（差し替え対象）
`resolvePlace(url)` が `DEMO_POOL` から URL のハッシュで結果を1つ選ぶ。シナリオ：

| scenario | 挙動 |
|---|---|
| `auto`    | 固有名・1件収束・単一地点 → 確認スキップで即ピン |
| `confirm` | 単一だが低確信 → 確認カード |
| `chain`   | チェーン複数ヒット → 候補リスト付き確認 |
| `none`    | 一般名詞 / 場所なし投稿 → 「見つかりませんでした」 |

### 画面の状態遷移（`app/(tabs)/add.tsx`）
```
idle → (解析する) → analyzing
analyzing → found+autoConfirm → addSpot → 地図へ
          → found/ambiguous   → confirm（カード）→ (これで保存) → addSpot → 地図へ
          → none              → 「見つかりませんでした」→ (別のリンク) → idle
```

### 保存と永続化
- `addSpot(spot, address)`：
  1. `spots` state に prepend（重複は無視）
  2. `savedSpotIds` に追加（地図の `visibleSpots` に乗る → ピン表示）
  3. `insertSpot()` で Supabase に upsert（best-effort、失敗しても UI は進む）
- `insertSpot` の round-trip：category → 代表 Places type（`CATEGORY_TYPE`）に変換して
  `primary_type` / `types` に格納。再 fetch 時に `categoryFromTypes` で同じ category へ復元。
- デモ spot は `photo_path = null` → 写真は絵文字フォールバック（写真表示の方針は別途）。

---

## 3. 本番化（キーを入れる時にやること）

**差し替えは `src/lib/importSpot.ts` の `resolvePlace()` 1関数だけ**。確認カード・3条件スキップ・
保存・ピン表示は変更不要。

1. **SNS キャプション取得**：TikTok は oEmbed で無料取得可。Instagram はトークン必須 → 実質バックエンド。
2. **LLM 抽出**：キャプション文 → 店名 + 信頼度（+「場所なし」を返せる）。
3. **Google Places**：`searchByText` → `fetchFields`（place_id / 座標 / businessStatus / 写真）。
4. **写真**：ベスト1枚を `spot-photos` バケットへアップ → `photo_path` を保存。
5. **キーの置き場所**：クライアント（`EXPO_PUBLIC_*`）はバンドルに露出するため、
   **Supabase Edge Function にキーを隠してサーバ側で解析 → insert する構成を推奨**。
