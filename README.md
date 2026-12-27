# いつ？どこ？（日程調整掲示板）

数人の宴会やハイキングなどの日程調整を、**ログイン不要・スマホ（LINE内ブラウザ）優先** でかんたんに行える Web アプリケーションです。
日程調整に加えて、お店・料理・ハイキングルートなどの「希望タブ」も同じ URL・同じメンバーで集計でき、集計一覧表はそのまま A4 横向きで印刷・PDF 保存できます。

---

## 主な機能

- **ログイン不要・カレンダー直接タップで回答**: 参加者は共有された URL を開き、お名前を選んで（または「＋ 新しいお名前として回答」から登録して）、カレンダーの候補日をタップするだけで `〇 / △ / ×` を入力できます。
- **自由記述コメント（1人1欄・文字数制限なし）**: 日程タブ・希望タブそれぞれの画面下部に自由コメント欄を 1 つ配置しています。状況確認画面では表のお名前横の `💬` アイコンと、表下部の「みんなのコメント一覧」の両方で読めます。
- **開始日〜終了日の範囲一括選択＋個別タップ**: 幹事はページ作成・候補日編集時に「期間でまとめて追加」と「カレンダーから個別に選択・解除」の両方が使えます（最大 60 日）。
- **状況確認＆自動集計＆印刷 / PDF 保存**: 全員の回答を縦横切替可能な表で確認でき、回答人数最多の中から `×` 最少 → `〇` 最多の有力候補を自動でハイライト表示します。「一覧表を印刷 / PDF保存」ボタンから、A4 横向きのきれいな書式で PDF 保存・印刷できます。
- **希望タブ（オプション）**: 幹事が選択肢（名称・メモ・外部 URL）を追加すると、画面上部にタブが現れます。決定日設定後は「決定日に来られる人だけで集計」トグルも使えます。希望タブからの新規お名前登録にも対応しています。
- **LINE で送る（文言編集・保存対応）＆次回引き継ぎ**: 開いているタブに応じた URL と案内文で LINE 共有でき、モーダル内で編集した送信文言をイベントごとに保存できます。前回の参加者氏名をそのまま引き継いで次回のページを作成できます。

---

## 構成

| 役割 | 技術・配置先 |
| :--- | :--- |
| フロントエンド | HTML / CSS / JavaScript（ES Modules・ビルド不要） → `docs/`（GitHub Pages 公開ルート） |
| バックエンド API | Cloudflare Workers（無料枠） → `worker/src/` |
| データベース | Cloudflare D1（SQLite 互換・無料枠） → `worker/schema.sql` |
| 自動テスト | Node.js 標準テストランナー（`node --test`） → `test/` |

---

## 本番公開手順（Cloudflare Workers / D1 + GitHub Pages）

### 1. Cloudflare D1 の作成とスキーマ適用

```bash
cd worker
npx wrangler login
npx wrangler d1 create schedule-board
```

発行された `database_id` を `worker/wrangler.toml` の `REPLACE_WITH_D1_DATABASE_ID` に記入し、本番 D1 へテーブルを作成します。

```bash
npx wrangler d1 execute schedule-board --remote --file=./schema.sql
```

### 2. 合言葉（シークレット）の登録と Workers デプロイ

合言葉はリポジトリに書かず、必ず Cloudflare の Secret として登録します（数字 4 桁）。

```bash
npx wrangler secret put ORGANIZER_PASS
npx wrangler secret put MASTER_PASS
```

`worker/wrangler.toml` の `ALLOWED_ORIGIN` がご自身の GitHub Pages オリジン（例: `https://ku-tky-lab.github.io`）になっていることを確認してデプロイします。

```bash
npx wrangler deploy
```

### 3. GitHub Pages の設定

1. `docs/config.js` の `API_BASE` をデプロイした Workers の URL（例: `https://itudoco-api.<アカウント>.workers.dev`）に変更してコミット・プッシュします。
2. GitHub リポジトリの **Settings → Pages** を開き、Source を **Deploy from a branch**、Branch を `main`、Folder を `/docs` に設定して保存します。

---

## 自動テストの実行

前提: **Node.js 22 以上**（結合テストは `node:sqlite` を使用するため Node.js 24 推奨）

```bash
node --test test/*.test.js
```

---

## 制限事項・セキュリティ上の注意

- **利用前提**: 個人・少人数グループ（友人・サークル等）での利用を前提としています。
- **URL 共有・認証上の注意**:
  - 幹事・マスターの合言葉は数字 4 桁で強度が低いため、不特定多数が閲覧する場には URL を公開しないでください。
  - URL を知っている人はログインなしで回答の閲覧・修正および LINE 送信文言の更新ができるため、**機密情報や公開したくない個人情報は入力しないでください**。
- **入力上限**: イベント名 60 字、候補日 60 日（最低 1 日残し）、日別メモ 30 字、参加者 50 名、お名前 20 字、開催メモ 2000 字、希望タブ名 10 字、選択肢 20 件（名称 30 字・メモ 50 字・URL 500 字 `http://` または `https://` のみ）、自由コメント文字数制限なし（リクエスト本文の安全上限 128 KB）。
- **合言葉の総当たり対策**: 同一 IP で 15 分間に 5 回失敗、または全体で 24 時間に 20 回失敗すると認証 API は `429` を返します（参加者の閲覧・回答は引き続き利用可能）。管理者がロックを緊急解除したい場合は以下を実行します：
  ```bash
  npx wrangler d1 execute schedule-board --remote --command "DELETE FROM auth_failures;"
  ```
- **公開リポジトリの注意**: 合言葉（`ORGANIZER_PASS`, `MASTER_PASS`）・実データ・個人のメールアドレスはリポジトリに絶対に含めないでください。

---

## ライセンス

[MIT License](LICENSE)
