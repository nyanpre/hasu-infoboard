# 蓮ノ空 情報まとめ（非公式ファンページ）

蓮ノ空女学院スクールアイドルクラブのライブ／イベント・生放送・CD/Blu-ray発売・
グッズ予約／発売・コラボ・ゲーム内イベントをまとめた、ファン個人運営の非公式ページです。
公式とは関係ありません。正確な情報は公式発表をご確認ください。

公開URL: https://nyanpre.github.io/hasu-infoboard/

## 構成

ビルド不要の静的サイトです。

- `index.html` — ページ本体
- `assets/style.css` — スタイル
- `assets/app.js` — 表示ロジックと設定
- `data/events.json` — 公開用イベントデータ（生成物。直接編集しない）
- `tools/export_data.py` — 元データから `data/events.json` を生成（`--push` でcommit/pushまで）
- `.github/workflows/pages.yml` — GitHub Pages へのデプロイ（push で自動、失敗時は最大3回まで試行）

## データ連携（リポジトリ内JSONが正）

ページはまずリポジトリ内の `data/events.json` を読みます。
これはローカルの `~/workspace/x-discord-watcher/hasu_events.json` から
`tools/export_data.py` で生成した公開用データです
（表示に必要な項目だけをホワイトリストで含み、`series` / `account` 等の
内部項目は含めません）。

### 朝の更新（再生成してpush）

元データ `hasu_events.json` を更新したら、次の1コマンドで
`data/events.json` の再生成・commit・push まで行います。
変更がなければ commit/push はしません。push 後は GitHub Pages へ自動デプロイされます。

```sh
python3 ~/workspace/hasu-infoboard/tools/export_data.py --push
```

生成だけしたい場合は `--push` を外します。
`--source` / `--output` で入出力を差し替えられます。

### フォールバック（シートgviz・サンプル）

取得順は `data/events.json` → Googleスプレッドシート gviz → サンプルデータ です。

- シート「蓮ノ空まとめ」（IDは `assets/app.js` 冒頭の `SHEET_ID`）は
  リンク共有設定ができておらず gviz が401になるため、現状は使えません。
  そのためシートを先に読む順序にはしていません（実データ表示にならなくなるため）。
  将来リンク共有できるようになっても、JSONが読める限りシートは読みません。
- JSONもシートも読めなかった時だけ、表示確認用サンプルと注記を表示します。
  実データ表示時にサンプル注記は出ません。

シート側の想定列（フォールバック用）: Aイベント名 B区分 C開催日（発売日）
D時間 E会場 F申込開始日 G申込締切日 H申込状況 I元投稿URL J備考 Kカテゴリ（任意）。
1行目がヘッダーの場合はヘッダー名で列を対応付け、カテゴリ列がなければ
区分・イベント名・備考から推定します（判定は `assets/app.js` の `detectCategory`）。
カテゴリ: ライブ/イベント、生放送、CD/Blu-ray発売、グッズ予約、グッズ発売、
コラボ、ゲーム内イベント、その他。

`data/events.json` の各項目: `name` / `category` / `event_date` / `event_end` /
`time` / `venue` / `apply_start` / `apply_deadline` / `phases`
（`label` / `kind` / `apply_start` / `apply_deadline` の配列）/
`status` / `url` / `body`（備考）。
締切強調（3日以内=赤、7日以内=橙）は申込締切と各フェーズ締切のうち
直近の未来のものを見ます。

## ローカル確認

```sh
python3 -m http.server 8000
# http://localhost:8000/ を開く
```
