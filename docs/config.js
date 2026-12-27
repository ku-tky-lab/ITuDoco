// API ベースURL設定（Cloudflare Workers デプロイ後に発行されたURLを記入する）
// 例: export const API_BASE = 'https://itudoco-api.<アカウント>.workers.dev';
// 合言葉や実データはここに書かないこと
export const API_BASE = 'https://itudoco-api.tj4zrwg5pw.workers.dev';

// UI基準メタデータ（全画面フッターに表示）
export const APP_META = Object.freeze({
  name: 'いつ？どこ？',
  version: '1.1.1',
  createdAt: '2026-12-26',
  updatedAt: '2026-12-27',
  authorName: 'ku-tky-lab',
  authorUrl: 'https://github.com/ku-tky-lab',
  // 将来 OFUSE / Buy Me a Coffee 等の応援リンクを載せる場合にURLを記入（空なら非表示）
  supportUrl: '',
  supportLabel: '開発を応援する',
});
