# みんなトーク（Render版）

## ファイル
- `public/` : GitHub Pagesで公開する画面ファイル
- `server.js` : Renderで動かすNode.js API
- `package.json` : Node.js依存関係と起動コマンド
- `schema.sql` : Render PostgreSQLに作るテーブル

## Renderの設定
1. RenderでPostgreSQLデータベースを作成する。
2. データベースのInternal Database URLをWeb Serviceの`DATABASE_URL`環境変数に設定する。
3. `schema.sql`のSQLをデータベースに一度実行する。
4. Web Serviceを作成し、Root Directoryを空欄（リポジトリ直下）、Build Commandを`npm install`、Start Commandを`npm start`にする。
5. Environmentに`DATABASE_URL`と`FRONTEND_ORIGIN`を設定する。`FRONTEND_ORIGIN`はGitHub PagesのURL（例 `https://ユーザー名.github.io`）。
6. デプロイ後のRender URLをGitHubリポジトリの`public/app.js`にある`API`へ設定する。

## GitHub Pages
`public/index.html`、`public/style.css`、`public/app.js`の3ファイルをGitHub Pagesの公開ルートに置く。`app.js`のAPI URLは実際のRender URLに変更する。

注意：ニックネームだけのログインは本人確認ではありません。ほかの人が同じニックネームを使える試作仕様です。通話はWebRTCのSTUNのみで、ネットワークによって接続できない場合があります。ブラウザ通知はアプリを開いている間が中心です。
