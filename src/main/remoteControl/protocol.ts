/**
 * Stream Deck などの外部からの操作 (リモート操作) で、unacast と外部のクライアントがやり取りする内容。
 *
 * WebSocket (ws://127.0.0.1:<port>) で JSON を送り合う。
 * - unacast → クライアント: 接続時と状態が変わるたびに RemoteStateMessage を送る
 * - unacast → クライアント: 接続時に直近のコメントを、その後はコメントを受信するたびに RemoteCommentsMessage を送る
 * - クライアント → unacast: RemoteCommandMessage を送ると、RemoteResultMessage が返る
 *
 * Stream Deck プラグイン (streamdeck/src/protocol.ts) に同じ定義の写しがある。変える時は両方を合わせること。
 */

export const REMOTE_PROTOCOL_VERSION = 1;

/** 取得先 */
export const REMOTE_SOURCES = ['bbs', 'jpnkn', 'youtube', 'twitch', 'niconico', 'twitcasting', 'stt'] as const;
export type RemoteSource = (typeof REMOTE_SOURCES)[number];

/** 取得先の接続状態。設定画面の status の丸アイコンと同じ判定 (ok = 緑, error = 赤, idle = 灰) */
export type RemoteSourceLevel = 'ok' | 'error' | 'idle';

export type RemoteSourceState = {
  /** 設定されているか (ID や URL が入っているか) */
  configured: boolean;
  level: RemoteSourceLevel;
  /** 設定画面の status の文言 */
  message: string;
  /** 配信画面に表示するか */
  broadcast: boolean;
};

export type RemoteState = {
  server: {
    /** サーバー起動中か */
    running: boolean;
    /** サーバーを起動できるか (設定画面の準備ができているか) */
    canStart: boolean;
    /** 配信画面 (OBS のブラウザソースなど) の接続数 */
    displayClients: number;
  };
  sources: Record<RemoteSource, RemoteSourceState>;
  speech: {
    /** 読み上げ中か */
    active: boolean;
    /** 読み上げ音量 (-1〜100。-1 は棒読みちゃん側の設定に従う) */
    volume: number;
  };
  se: {
    /** 着信音を鳴らすか */
    enabled: boolean;
    /** 着信音の音量 (0〜100) */
    volume: number;
  };
  chatWindow: {
    alwaysOnTop: boolean;
    frameless: boolean;
    clickThrough: boolean;
  };
  thread: {
    title: string;
    /** 読み込み済みのレス番号 (未読み込みは 0) */
    resNumber: number;
    /** レス数の上限の目安 (「スレのレス数が超えた時の通知」の値。未設定なら 1000) */
    limit: number;
  };
  comments: {
    /** 最新のコメントを上に出すか (unacast の「表示順」の設定。false なら最新が下) */
    newestOnTop: boolean;
  };
};

export type RemoteStateMessage = { type: 'state'; version: number; state: RemoteState };

/** コメントの本文の部品。文字か、エモートなどの画像 (image は https の URL、alt はその名前) */
export type RemoteCommentPart = { text: string } | { image: string; alt: string };

/** 受信したコメント。チャットウィンドウに出るもの (配信画面に出さない取得先・通常の NG も含む) */
export type RemoteComment = {
  /** unacast の起動中に一意な通し番号 */
  id: number;
  /** 取得先 (system は unacast からのお知らせ) */
  from: 'system' | 'bbs' | 'youtube' | 'twitch' | 'niconico' | 'twitcasting' | 'jpnkn' | 'stt' | 'external';
  /** レス番号 (掲示板など) */
  number?: string;
  /** 名前 (HTML を除いた文字だけ) */
  name: string;
  /** 本文 (HTML を除いた文字だけ。改行は空白にし、エモートなどの画像は名前の文字にする) */
  text: string;
  /**
   * 本文を、文字とエモート (画像) に分けたもの。エモートを含む Twitch・YouTube のコメントだけ付く。
   * 表示側は画像を出せない時、画像の代わりに alt を出すか、text を使う
   */
  parts?: RemoteCommentPart[];
  /** NG ワードに該当した (チャットウィンドウでは NG マーク付きで出るもの) */
  ng?: boolean;
  /** AA と判定された (本文を 1 行にすると崩れるので、表示側で扱いを変える) */
  aa?: boolean;
  /** 受信した時刻 (UNIX ミリ秒) */
  time: number;
};

/**
 * コメント。reset が true なら、これまでのコメントを捨ててから comments を使う (サーバー起動時など)。
 * comments は表示順の設定に関わらず、常に古い順に並べる
 */
export type RemoteCommentsMessage = { type: 'comments'; reset?: boolean; comments: RemoteComment[] };

/** 設定の変更で変えられる項目 */
export type RemoteConfigChange =
  | { key: 'playSe'; value: boolean }
  | { key: 'playSeVolume'; value: number }
  | { key: 'bouyomiVolume'; value: number }
  | { key: 'sourceBroadcast'; source: RemoteSource; value: boolean };

export type RemoteCommand =
  | { command: 'server.start' }
  | { command: 'server.stop' }
  | { command: 'speech.stop' }
  | { command: 'chatWindow.set'; patch: Partial<RemoteState['chatWindow']> }
  | ({ command: 'config.set' } & RemoteConfigChange)
  /**
   * 設定を変える。patch は {"項目名": 値}。入れ子の項目は変える部分だけでよく、配列は丸ごと置き換える。
   * 全項目を変えられる (項目の説明は unacast の src/main/remoteControl/configSchema.ts)。不正な値なら何も変えずに失敗を返す
   */
  | { command: 'config.patch'; patch: Record<string, unknown> }
  | { command: 'thread.openBrowser' }
  /** 設定画面の「テスト」と同じく、テストのコメントを流す。name・text を渡すとその名前・本文で流す (省略時はいつもの名前と、決まった文からランダム) */
  | { command: 'comment.test'; name?: string; text?: string };

export type RemoteCommandMessage = { type: 'command'; id?: string } & RemoteCommand;

export type RemoteResultMessage = { type: 'result'; id?: string; ok: boolean; error?: string };
