# claude_chord

Claude にピアノのコードを教わるときに、音と鍵盤を出すための Web 画面。

Claude Code に「Cmaj7 弾いて」と頼むと、ブラウザの鍵盤に色がついて音が鳴る。スマホの ChatGPT（Work のライブ音声対話）に話しかけるだけでも鳴らせる。MIDI キーボードをつなぐと、自分が押さえているコードの候補も出る。

![コードを1つ鳴らしたところ](docs/chord.png)

![進行と MIDI 入力](docs/progression.png)

- 青（左）：Claude が鳴らしたコード。進行は四角で並び、今のコードが青になる。四角の幅は拍数
- 赤橙（右）：MIDI キーボードで押さえている音と、コードの候補（確率つき）
- 鍵盤は両方の色。重なったところは上が青、下が赤橙

## 準備

- Node.js 22 以上
- Chrome か Edge（MIDI を使うなら必須）

```
npm install
npm run samples   # ピアノ音源を public/samples/ に落とす（なくてもネットから読む）
./chord open      # サーバーを起動して、専用の Chrome ウィンドウを開く
```

`./chord open` で開くウィンドウは自動再生を許可してあるので、クリックしなくても音が出る。普通のタブで開いた場合は、一度クリックすると音が出るようになる。

## 使い方

基本は、このディレクトリで Claude Code を開いて、日本語で頼めばいい。どう弾くかの決まりは `CLAUDE.md` に書いてあるので、Claude はそれに従ってコマンドを叩く。

- 「Cmaj7 弾いて」「Dm7 の第1転回形」「G7(b9,13) をドロップ2で」
- 「Dm7 G7 CM7 をループで」「テンポ 120 にして」「3つ目を半拍に」
- 「丸の内サディスティックのサビのコード弾いて」：曲のコード進行は弾く。メロディは弾かない。版によってコードが違うときは、候補を出して確認してくる
- 「クイズ出して」：Claude がコードを選んで、答えを伏せて鳴らす。答えると正解か不正解かだけ返ってくる
- 「MIDI 挿した」：接続を確認して、直せるところは直す（sudo が要るものは頼んでくる）

### クイズ

![クイズ](docs/quiz.png)

- 画面のコード名は「?」になる。鍵盤の色とドレミは出る。音だけで当てたいなら画面を見なければいい
- 答えを出すまで、4拍ごとに鳴り続ける（進行ならループ）
- 「答えを見る」ボタンか、Claude に「答えは？」で答えが出る

### 自分でコマンドを叩く場合

```
./chord "Cmaj7"                              # コード1つ
./chord "Dm7" --inv 1                        # 転回形
./chord "G7(b9,13)" --voicing drop2          # ボイシング（close / drop2 / drop3 / shell / spread / onehand）
./chord "F3 A3 C4 E4"                        # 音を1つずつ指定（C4 = 中央のド）
./chord prog "Dm7" "G7" "CM7" --bpm 100 --loop
./chord prog "CM7:3" "Bm7:2" "Bbm7:1" "Am7:1/2"   # コロンの後ろが拍数（1/4拍刻み）
./chord pause / resume / jump 3 / bpm 120 / len 3 1/2
./chord "Am7" --quiz                         # 答えを伏せて鳴らす
./chord reveal                               # 答えを出す
./chord clear                                # 消す
./chord status                               # ブラウザ・音・MIDI の状態
./chord --dry "Am7/G"                        # 鳴らさずに解釈だけ見る
```

全部のオプションは `./chord --help`。

- 拍数を書かなければ1コード2拍、BPM 80
- 書けるコード表記：`M7 maj7 △7`、`m -`、`dim o`、`m7b5 ø`、`aug +`、`sus2 sus4`、`6 m6 69`、`add9`、`9 11 13`、`7(b9,13)`、`alt`、`omit3`、`mM7`、オンコード `C/E` など。全角や `♯♭` でもいい
- 表示は日本のコード譜でよく使う書き方にそろえる（`M7`、`m7(b5)`、`7(b9,13)` など）

### ブラウザでの操作

- 四角をクリックすると、そのコードへ飛ぶ
- 四角の右端をドラッグすると、長さが変わる（1/4拍刻み）
- Space で再生と一時停止、Esc でリセット
- BPM スライダー（進行のときだけ出る）
- 画面の鍵盤をクリックしても、MIDI と同じようにコードを推定する

## スマホに話しかけて鳴らす（ChatGPT Work のライブ音声対話）

スマホの ChatGPT で Work を開いてライブ音声対話にし、「Dm7 G7 CM7 をループで弾いて」と話しかけるだけで、PC の画面でコードが鳴る。ピアノの前に座ったまま、手を止めずに頼める。

ChatGPT Work は自分のコンテナで curl を実行できる。それで PC の URL を叩くと、ngrok 経由でこの PC に届く。

```
スマホに話す → ChatGPT Work → コンテナの curl → ngrok → src/remote/gateway.ts（127.0.0.1:5190）→ 既存サーバー → ブラウザで鳴る
```

### 1. ngrok を入れる（最初の1回だけ）

1. https://ngrok.com に無料登録する。無料アカウントでも固定のドメインが1つもらえるので、起動し直しても URL が変わらない
2. https://ngrok.com/download から ngrok を入れる
3. ダッシュボードの「Your Authtoken」をコピーして登録する

```
ngrok config add-authtoken <authtoken>
```

authtoken は `~/.config/ngrok/ngrok.yml` に入る。リポジトリには入れない。

### 2. PC 側を起動する

```
./chord open              # 画面を開く（音が出る専用ウィンドウ）
scripts/remote.sh start   # 演奏の入口と ngrok を起動して、叩く URL を出す
```

- `REMOTE_PLAY_URL=https://xxxx.ngrok-free.dev/p/<トークン>` のように出る
- トークンは初回に自動で作って `~/.config/claude-chord/remote-token`（chmod 600）に置く
- 止めるときは `scripts/remote.sh stop`。届いたリクエストは `scripts/remote.sh log` で見られる
- PC がスリープすると届かない

### 3. ChatGPT Work にプロンプトを貼る

```
scripts/remote.sh prompt
```

URL を埋めたプロンプトが出るので、ChatGPT Work の会話に最初に貼る（テンプレートは `docs/chatgpt-work-prompt.md`）。中身はこういうもの。

- 仕組みと URL
- 操作の一覧と書き方（日本語の音名を英語に直す、など）
- 弾くときの決まり（1回の演奏は curl 1回にまとめる、エラーのときに推測で別のコードを鳴らさない、著作権のある曲のメロディは弾かない）
- クイズの進め方（コード名を base64 で隠して出す、答えには正解か不正解かだけ返す）
- 音声で話すときの返事の仕方（短く、URL やコマンドを読み上げない）

貼ったら、そのままライブ音声対話に切り替えて話しかける。

- 「Cmaj7 弾いて」
- 「ツーファイブワンを Cで、ループで」
- 「テンポ上げて」「止めて」
- 「クイズ出して」→「Eセブン？」→「不正解。」

### 外から叩ける操作

外に出すのは、演奏まわりの決まった操作だけ。WebUI やサーバーそのものは出さない。1分に60回まで。

- `play`（`chord=` `chords=` `notes=` のどれか1つ。`bpm` `loop=1` `voicing` `arp=1` `inv` `dur` `beats` `quiz=1`）
- `quiz` `reveal` `check` `stop` `pause` `resume` `toggle` `jump?n=` `bpm?v=` `len?n=&beats=` `status`

```
curl -sG "$REMOTE_PLAY_URL/play" --data-urlencode "chords=Dm7,G7,CM7" --data-urlencode "loop=1"
```

### 気をつけること

- URL にはトークンが入る。人に見せたり、メッセージアプリに貼ったりしない。リンクのプレビューを作るクローラーが開いて、音が鳴る（Messenger 系で実際に鳴った）
- 漏れたら `~/.config/claude-chord/remote-token` を消して `scripts/remote.sh stop && scripts/remote.sh start` で作り直す

### 試してわかったこと（2026-11 時点）

- ChatGPT のコンテナは、外への通信を全部 OpenAI のプロキシに通している。Cloudflare の quick tunnel（`trycloudflare.com`）はそこで「Your request was blocked.」にされる。ngrok、Dev Tunnels、zrok のドメインは通る
- ChatGPT の普通のチャットの「URL を開く」機能や、Claude アプリの「URL を開く」機能では鳴らせなかった（前者は安全チェック、後者は Cloudflare が足す robots.txt で止まる）

## ChatGPT のカスタム MCP から鳴らす（未確認）

`src/mcp/server.ts` に MCP サーバーがある。OpenAI の Secure MCP Tunnel（`scripts/tunnel.sh`）でつなぐ想定で作った。ただ、ChatGPT Business でワークスペースの管理者権限がないと設定できなかった。ChatGPT からは動かせていない。詳しくは `CLAUDE.md`。

## 構成

```
chord                  CLI（Claude が叩く）
src/core/              コード名のパーサ、ボイシング、MIDI からのコード推定
src/server/server.ts   ローカルサーバー（127.0.0.1:5175、SSE でブラウザに送る）
src/web/main.ts        ブラウザ側（鍵盤、Tone.js で再生、Web MIDI）
src/remote/gateway.ts  ChatGPT Work から curl で叩く入口（127.0.0.1:5190）
src/mcp/server.ts      MCP サーバー（127.0.0.1:5180）
scripts/               MIDI の接続チェック、ngrok と tunnel-client の起動
docs/                  スクショ、ChatGPT Work に貼るプロンプト
test/                  テスト（npm test）
```

細かい仕様と、Claude が守る決まりは `CLAUDE.md` に書いてある。
