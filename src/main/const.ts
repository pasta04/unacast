export const electronEvent = {
  /** サーバー起動 (renderer → main, invoke。待ち受けの成否を StartServerResult で返す) */
  START_SERVER: 'start-server',
  /** サーバー停止 (renderer → main, invoke。待ち受けを閉じ終えてから resolve する) */
  STOP_SERVER: 'stop-server',
  /** Config適用 */
  APPLY_CONFIG: 'apply-config',

  /** アラート表示 */
  SHOW_ALERT: 'show-alert',

  SAVE_CONFIG: 'save-config',

  /** 棒読み再生 */
  PLAY_TAMIYASU: 'play-tamiyasu',
  /** レス着信音再生 */
  PLAY_SOUND_START: 'play-sound-start',
  PLAY_SOUND_END: 'play-sound-end',

  WAIT_YOMIKO_TIME: 'wait-yomiko-time',
  SPEAK_WAV: 'speak-wav',
  ABORT_WAV: 'abort-wav',
  SPEAKING_END: 'speaking-end',
  /** 棒読みちゃん・民安★Talk の「読んでいる時間相当の待ち」を打ち切る main → renderer (読み上げ中断時) */
  CANCEL_WAIT_YOMIKO_TIME: 'cancel-wait-yomiko-time',

  /** 読み上げ中かどうかの取得・変更通知 (#77) */
  GET_SPEECH_STATE: 'get-speech-state',
  SPEECH_STATE_UPDATED: 'speech-state-updated',
  /** 読み上げを中断する renderer → main */
  STOP_SPEECH: 'stop-speech',

  /** カメラ列挙で詰まった Video Capture サービスを止めて、enumerateDevices を進める renderer → main */
  RESTART_VIDEO_CAPTURE_SERVICE: 'restart-video-capture-service',

  // VOICEVOX の読み込み renderer → main
  LOAD_VOICEVOX: 'load-voicevox',
  // VOICEVOX の状態更新 renderer ← main
  UPDATE_VOICEVOX_CONFIG: 'update-voicevox-config',

  /** チャットウィンドウのユーザー CSS を適用 renderer(設定画面) → main → renderer(チャット) */
  APPLY_CHAT_WINDOW_CSS: 'apply-chat-window-css',
  /** チャットウィンドウのユーザー CSS を取得 (チャットウィンドウの読み込み時) */
  GET_CHAT_WINDOW_CSS: 'get-chat-window-css',

  /** チャットウィンドウの表示モード (最前面・枠なし/背景透過・クリック透過) の取得・変更・変更通知 */
  GET_CHAT_WINDOW_MODE: 'get-chat-window-mode',
  SET_CHAT_WINDOW_MODE: 'set-chat-window-mode',
  CHAT_WINDOW_MODE_UPDATED: 'chat-window-mode-updated',
  /** Stream Deck などからのリモート操作: 受け口の状態取得・設定変更・状態変更通知 */
  GET_REMOTE_CONTROL_STATUS: 'get-remote-control-status',
  SET_REMOTE_CONTROL_SETTINGS: 'set-remote-control-settings',
  REMOTE_CONTROL_STATUS_UPDATED: 'remote-control-status-updated',
  /** リモート操作: 設定画面が持つ状態を main へ送る (renderer → main) */
  REMOTE_RENDERER_STATE: 'remote-renderer-state',
  /** リモート操作: 設定画面で実行する操作 (サーバー起動・停止、設定の変更など) (main → renderer) */
  REMOTE_COMMAND: 'remote-command',
  /** リモート操作・MCP サーバー: 設定画面への問い合わせ (main → renderer) と、その答え (renderer → main) */
  REMOTE_REQUEST: 'remote-request',
  REMOTE_RESPONSE: 'remote-response',
  /** MCP サーバー: 受け口の状態取得・設定変更・状態変更通知 */
  GET_MCP_STATUS: 'get-mcp-status',
  SET_MCP_SETTINGS: 'set-mcp-settings',
  MCP_STATUS_UPDATED: 'mcp-status-updated',
  /**
   * YouTube のログイン状態 (ボット確認の対処用)。ブラウザから書き出した Cookie の取り込み・削除・状態取得・状態変更通知。
   * アプリ内でのログインは、Google が組み込みのブラウザからのログインを拒否するため使えない
   */
  YOUTUBE_IMPORT_COOKIES: 'youtube-import-cookies',
  YOUTUBE_CLEAR_COOKIES: 'youtube-clear-cookies',
  /** 取り込んだ Cookie で YouTube にログインした状態になっているかを試す */
  YOUTUBE_TEST_LOGIN: 'youtube-test-login',
  GET_YOUTUBE_LOGIN_STATE: 'get-youtube-login-state',
  YOUTUBE_LOGIN_STATE_UPDATED: 'youtube-login-state-updated',
  /** X のログイン (配信ページのチャットを読むため)。ログインのウィンドウを開く・ログアウト・状態取得・状態変更通知 */
  X_OPEN_LOGIN: 'x-open-login',
  X_LOGOUT: 'x-logout',
  GET_X_LOGIN_STATE: 'get-x-login-state',
  X_LOGIN_STATE_UPDATED: 'x-login-state-updated',
  /** X のコメント取得に使っている配信ページを表示する (うまく取れない時の確認用) */
  X_SHOW_PAGE: 'x-show-page',
  /** YouTube Data API の API キー (利用者ごと) の状態取得・登録・削除・確認 */
  GET_YOUTUBE_API_KEY_STATE: 'get-youtube-api-key-state',
  SET_YOUTUBE_API_KEY: 'set-youtube-api-key',
  CLEAR_YOUTUBE_API_KEY: 'clear-youtube-api-key',
  TEST_YOUTUBE_API_KEY: 'test-youtube-api-key',
  /** チャットウィンドウを作り直した時に、作り直す前のコメントを戻す main → renderer(チャット) */
  RESTORE_CHAT_COMMENTS: 'restore-chat-comments',

  /** コメント表示 */
  SHOW_COMMENT: 'show-comment',
  /** コメント欄初期化 */
  CLEAR_COMMENT: 'clear-comment',

  /** 翻訳コメント表示 */
  SHOW_COMMENT_TL: 'show_comment_translate',

  /** サーバー起動の返信 */
  START_SERVER_REPLY: 'start-server-reply',

  /** 強制的に端にスクロール */
  FORCE_SCROLL: 'FORCE_SCROLL',

  /** ステータス更新 */
  UPDATE_STATUS: 'UPDATE_STATUS',

  /** コメントテスト */
  COMMENT_TEST: 'COMMENT_TEST',

  /** 画像プレビュー */
  PREVIEW_IMAGE: 'PREVIEW_IMAGE',

  /** スレッドブラウザを開く (renderer → main) */
  OPEN_THREAD_BROWSER: 'open-thread-browser',
  /** スレッドブラウザ: 初期化 (板情報の解決) */
  THREAD_BROWSER_INIT: 'thread-browser-init',
  /** スレッドブラウザ: スレ一覧取得 */
  THREAD_BROWSER_LIST: 'thread-browser-list',
  /** スレッドブラウザ: スレ内容プレビュー */
  THREAD_BROWSER_PREVIEW: 'thread-browser-preview',
  /** スレッドブラウザ: コメント読み込みスレッドの切り替え */
  THREAD_BROWSER_APPLY: 'thread-browser-apply',
  /**
   * スレッドブラウザ: main 側 config 未初期化時 (サーバー起動・適用前) のスレURL変更通知。
   * main → メイン設定ウィンドウ renderer。renderer 側で config.url を更新・永続化する。
   */
  THREAD_BROWSER_URL_SELECTED: 'thread-browser-url-selected',
  /** スレッドブラウザ: スレ立てフォームへのコピー元 (現在のスレの1レス目) 取得 */
  THREAD_BROWSER_CREATE_SOURCE: 'thread-browser-create-source',
  /** スレッドブラウザ: スレ立て実行 */
  THREAD_BROWSER_CREATE: 'thread-browser-create',
  /** 自動スレ立て: 生成されるタイトル・本文のプレビュー */
  AUTO_CREATE_THREAD_PREVIEW: 'auto-create-thread-preview',

  /** Sherpa Speech To text **/
  SHERPA_STT: 'sherpa-stt',
  /** クリップボードへの書き込み (renderer → main)。Electron 44 以降 renderer から clipboard を直接使えないため */
  CLIPBOARD_WRITE_TEXT: 'clipboard-write-text',
  /** クリップボードの読み出し (renderer → main) */
  CLIPBOARD_READ_TEXT: 'clipboard-read-text',
  /** 音声認識: マイク音声を認識プロセスへ直接送る MessagePort の受け渡し (main → renderer) */
  SHERPA_STT_AUDIO_PORT: 'sherpa-stt-audio-port',
};

/**
 * サーバー起動 (START_SERVER) の結果。
 * 待ち受け (listen) の成否を確かめてから返す。失敗した時は、サーバーが起動していない状態に戻っている。
 */
export type StartServerResult = { ok: true } | { ok: false; message: string };
