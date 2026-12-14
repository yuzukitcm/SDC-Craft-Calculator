# チーム在庫の有効化（管理者用）

GitHub Pagesの固定URLはそのままです。個人在庫はブラウザだけに保持され、WorkerとD1にはチーム在庫およびチームへの移動記録だけが入ります。合言葉はHTTPSで照合し、平文をDB・URL・ブラウザ保存に含めません。合言葉を知るメンバーは全員編集できます。現版では合言葉を忘れた場合の自動復旧はありません。

CloudflareのWorkers Freeを選択します。Workers/D1の利用枠は公式の[料金表](https://developers.cloudflare.com/d1/platform/pricing/)を参照してください。

1. Cloudflareの本人アカウントでWranglerを認証します（Wrangler 4.36以降）。`npx wrangler d1 create sdc-team-stock` で専用DBを作成。
2. このディレクトリの `wrangler.example.jsonc` をローカルの `wrangler.jsonc` にコピーし、作成されたD1のIDを設定します。
3. `npx wrangler d1 execute sdc-team-stock --remote --file=schema.sql` で空の専用DBを初期化します。
4. 32文字以上のランダムな値を `npx wrangler secret put TEAM_PEPPER` でWorker Secretに設定します。Secretをgit、チャット、ブラウザに貼らないでください。稼働後に値を変更すると既存の合言葉を照合できなくなります。
5. `npx wrangler deploy`。公開されたWorkerの正確なHTTPSアドレスを `team-config.js` に `https://<worker>.workers.dev/api/team` の形で設定します。 `index.html` のCSPにもそのオリジンを `connect-src` として個別に追加します。変更時は `team-config.js` のキャッシュ番号を上げます。
6. 仮のチーム名で作成・参加、別セッションからの更新、合言葉違いの拒否、移動の二重反映防止を確認してから、Pagesの公開ブランチに反映します。ユーザーのチーム名・合言葉はサービスのUIで設定します。

競合時には古い共有在庫を上書きせず、最新の読み込みを促します。移動は固有IDで二重追加を防ぎ、サーバーで確認してから個人側を差し引きます。通信断で結果未確認なら、同じチームで「移動を再確認」してください。その間は該当素材の個人側の数を変更しないでください。

## 無料枠に合わせた通信制御

通常の共有・保存にチーム一律の毎分上限を設けず、接続元単位の連打制限（90回/分）と参加・作成時の別枠（12回/分）を設けています。Cloudflareの制限は拠点ごとの概算です。参加後はブラウザのメモリに有効期限8時間の署名済み許可証を持ち、更新のたびに合言葉を送信しません。自動ポーリングなし、変更なしの保存はDBに書き込まず、ブラウザの事前確認は600秒キャッシュします。
