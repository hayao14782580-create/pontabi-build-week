@AGENTS.md

## Google Places API 費用設計

### SKU料金表（2026-06時点）

| ティア | Text Search (/1k) | Place Details (/1k) | 無料枠 |
|--------|-------------------|---------------------|--------|
| IDs Only | $0 | $0 | 無制限 |
| Essentials | (なし) | $7 | 5,000件/月 |
| Pro | $32 | $17 | 5,000件/月 |
| Enterprise | $35 | $20 | 1,000件/月 |
| Enterprise+Atmosphere | $40 | $25 | 1,000件/月 |

- 1リクエストで複数ティアのフィールドを混ぜた場合、最高ティア1つ分だけ課金
- 下位ティアのフィールドは上位に含まれる（Enterprise指定でEssentials〜Proも取得可）
- Text SearchとPlace Detailsで同ティアのフィールドは完全同一。値段だけ違う（検索コスト分）

### Pontabiの選択: searchByText(IDs-Only) + Place Details(Enterprise)

**理由:**
1. searchByTextはIDだけ取れば十分（$0）。名前・座標等をここで取ると$32〜$40になる
2. 詳細はPlace Details Enterpriseで取る（$20/1k）。rating・openingHoursが必要なため
3. DB蓄積でPlace Details呼び出しも不要になる（$0）→ フライホイール

**フロー:**
```
① LLM/oEmbedで場所名抽出
② Supabase逆引き(name一致) → ヒット: $0で終了
③ searchByText(IDs-Only) → place_id取得 → $0
④ place_idでSupabase再チェック → ヒット: $0で終了
⑤ 新規: Place Details(Enterprise) → 全情報取得 → $20/1k → DB保存
```

**禁止:** searchByTextにid以外のフィールドを入れない（$32〜$40になる）
**禁止:** editorialSummary/reviewsを取得しない（Enterprise+Atmosphere $25/$40になる）
