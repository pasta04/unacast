import electron from 'electron';
import electronlog from 'electron-log/renderer';
import { electronEvent, type StartServerResult } from '../../main/const';
import { sleep } from '../../main/util';
import { useAppStore } from './store';
import type { AppConfig } from './config';
import type { ChatWindowMode } from '../../main/chatWindowMode';
import type { YoutubeCookieImportResult, YoutubeLoginState, YoutubeLoginTestResult } from '../../main/youtube-chat/youtubeAuth';
import type { XLoginState } from '../../main/xLive/xAuth';
import type { YoutubeApiKeyState, YoutubeApiKeyTestResult } from '../../main/youtube-chat/youtubeApiKey';
import type { RemoteControlSettings, RemoteControlStatus } from '../../main/remoteControl';
import type { McpSettings, McpStatus } from '../../main/mcpServer';

const log = electronlog.scope('renderer-react');

const ipcRenderer = electron.ipcRenderer;

type UpdateStatusPayload = {
  commentType: 'bbs' | 'jpnkn' | 'youtube' | 'twitch' | 'niconico' | 'twitcasting' | 'x' | 'stt';
  category: string;
  message: string;
};

type VoicevoxConfigPayload = {
  path: string | undefined;
  available: boolean;
  /** 接続方式 (dll-0.15 / dll-0.16 = DLL直接読み込み, http = エンジンAPI) */
  mode: 'none' | 'dll-0.15' | 'dll-0.16' | 'http';
  speakers: { speaker: string; style: string }[];
  speakerAndStyle: string;
};

const voicevoxModeLabel: Record<VoicevoxConfigPayload['mode'], string> = {
  none: '-',
  'dll-0.15': 'DLL (core 0.15)',
  'dll-0.16': 'DLL (core 0.16)',
  http: 'エンジンAPI',
};

let speakWavElement: HTMLAudioElement | null = null;

const playSe = async (arg: { wavfilepath: string; volume: number; deviceId: string }) => {
  const audioElem = new Audio();
  try {
    await (audioElem as any).setSinkId(arg.deviceId);
    audioElem.volume = arg.volume / 100;
    audioElem.src = arg.wavfilepath;
    audioElem.play();
    audioElem.onended = () => ipcRenderer.send(electronEvent.PLAY_SOUND_END);
    audioElem.onerror = () => ipcRenderer.send(electronEvent.PLAY_SOUND_END);
  } catch (e) {
    log.error(e);
    ipcRenderer.send(electronEvent.PLAY_SOUND_END);
  }
};

const speakWav = async (arg: { wavblob: Uint8Array; volume: number; deviceId?: string }) => {
  const audioElem = new Audio();
  speakWavElement = audioElem;
  // TS の DOM lib 更新で BlobPart の ArrayBufferView が ArrayBuffer 限定にジェネリック化され、
  // Uint8Array<ArrayBufferLike> (= SharedArrayBuffer を含み得る) が直接渡せなくなった。
  // ランタイムでは問題ないので BlobPart にキャストする
  const blob = new Blob([arg.wavblob as BlobPart], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  try {
    if (arg.deviceId) {
      await (audioElem as any).setSinkId(arg.deviceId);
    }
    audioElem.volume = arg.volume / 100;
    audioElem.src = url;
    audioElem.play();
    audioElem.onended = () => {
      ipcRenderer.send(electronEvent.SPEAKING_END);
      URL.revokeObjectURL(url);
    };
    audioElem.onerror = () => {
      ipcRenderer.send(electronEvent.SPEAKING_END);
      URL.revokeObjectURL(url);
    };
  } catch (e) {
    log.error(e);
    ipcRenderer.send(electronEvent.SPEAKING_END);
    URL.revokeObjectURL(url);
  }
};

const abortWav = () => {
  if (speakWavElement != null) {
    speakWavElement.pause();
  }
};

/** 実行中の「読んでいる時間相当の待ち」を打ち切る関数 (読み上げ中断用) */
let cancelYomikoTime: (() => void) | null = null;

/**
 * 棒読みちゃん・民安★Talk が読んでいる時間相当を、音量 0 の音声合成で待つ。
 * 打ち切られた場合は 'canceled' を返す (呼び出し側は SPEAKING_END を送らない。
 * 中断時は main 側で待ちを終えているので、遅れて届いた SPEAKING_END が次の発話の待ちを終わらせないように)。
 */
const yomikoTime = async (msg: string) => {
  return new Promise<'end' | 'canceled'>((resolve) => {
    const uttr = new globalThis.SpeechSynthesisUtterance(msg);
    uttr.volume = 0;
    uttr.onend = () => resolve('end');
    const cancel = () => {
      speechSynthesis.cancel();
      resolve('canceled');
    };
    cancelYomikoTime = cancel;
    speechSynthesis.speak(uttr);
    sleep(10 * 1000).then(() => resolve('end'));
  }).finally(() => {
    cancelYomikoTime = null;
  });
};

/** メインプロセスからの IPC をすべて store に流し込む */
export const registerIpcSubscribers = () => {
  ipcRenderer.on(electronEvent.UPDATE_VOICEVOX_CONFIG, (_event: any, arg: VoicevoxConfigPayload) => {
    const speakers = arg.speakers.map((val) => ({
      value: `${val.speaker}\\${val.style}`,
      label: `${val.speaker} - ${val.style}`,
    }));
    useAppStore.getState().setVoicevoxSpeakers(speakers);
    useAppStore.getState().setStatus('voicevox', arg.available ? `OK [${voicevoxModeLabel[arg.mode] ?? arg.mode}]` : 'VOICEVOXが読み込めません (DLL・エンジンAPIとも接続不可)');
    // 既存値が speaker 一覧に無い場合は config 側を先頭に寄せておく
    const current = useAppStore.getState().config.voicevox.speakerAndStyle;
    if (current && !speakers.some((s) => s.value === current) && speakers.length > 0) {
      useAppStore.getState().setConfig('voicevox', { ...useAppStore.getState().config.voicevox, speakerAndStyle: speakers[0].value });
    }
  });

  ipcRenderer.on(electronEvent.START_SERVER_REPLY, (_event: any, arg: any) => {
    log.debug(arg);
  });

  ipcRenderer.on(electronEvent.PLAY_SOUND_START, (_event: any, arg: { wavfilepath: string; volume: number; deviceId: string }) => {
    playSe(arg);
  });

  ipcRenderer.on(electronEvent.SPEAK_WAV, async (_event: any, arg: { wavblob: Uint8Array; volume: number; deviceId?: string }) => {
    await speakWav(arg);
  });

  ipcRenderer.on(electronEvent.ABORT_WAV, () => {
    abortWav();
  });

  ipcRenderer.on(electronEvent.WAIT_YOMIKO_TIME, async (_event: any, arg: string) => {
    const result = await yomikoTime(arg);
    if (result === 'end') ipcRenderer.send(electronEvent.SPEAKING_END);
  });

  ipcRenderer.on(electronEvent.CANCEL_WAIT_YOMIKO_TIME, () => {
    cancelYomikoTime?.();
  });

  ipcRenderer.on(electronEvent.SHOW_ALERT, (_event: any, args: string) => {
    useAppStore.getState().openAlert(args);
  });

  ipcRenderer.on(electronEvent.UPDATE_STATUS, (_event: any, args: UpdateStatusPayload) => {
    const { setStatus } = useAppStore.getState();
    switch (args.commentType) {
      case 'bbs':
        if (args.category === 'title') setStatus('bbsTitle', args.message);
        else if (args.category === 'status') setStatus('bbs', args.message);
        break;
      case 'jpnkn':
        if (args.category === 'status') setStatus('jpnknFast', args.message);
        break;
      case 'youtube':
        if (args.category === 'status') setStatus('youtube', args.message);
        else setStatus('youtubeLiveId', args.message);
        break;
      case 'twitch':
        setStatus('twitch', args.message);
        break;
      case 'niconico':
        if (args.category === 'status') setStatus('niconico', args.message);
        break;
      case 'twitcasting':
        if (args.category === 'status') setStatus('twitcasting', args.message);
        break;
      case 'x':
        if (args.category === 'status') setStatus('x', args.message);
        break;
      case 'stt':
        switch (args.category) {
          case 'status':
            setStatus('stt', args.message);
            break;
          case 'modelStatus':
            setStatus('sttModel', args.message);
            break;
        }
        break;
    }
  });

  // main プロセス側で config が書き換えられた時の通知 (自動スレ移動・スレッドブラウザによる url 変更)。
  // フォーム編集中の値を消さないよう、未編集のフィールドだけマージする。
  ipcRenderer.on(electronEvent.SAVE_CONFIG, (_event: any, arg: AppConfig) => {
    useAppStore.getState().mergeFromServer(arg);
    useAppStore.getState().persist();
  });

  // スレッドブラウザでのスレ移動 (main 側 config 未初期化時のフォールバック)。
  // url フィールドだけ更新して永続化する。適用ボタンで main へ反映される。
  ipcRenderer.on(electronEvent.THREAD_BROWSER_URL_SELECTED, (_event: any, url: string) => {
    useAppStore.getState().setConfig('url', url);
    useAppStore.getState().persist();
  });

  ipcRenderer.on(electronEvent.PREVIEW_IMAGE, (_event: any, url: string) => {
    (window as any).electron?.imagePreviewWindow?.webContents?.send(electronEvent.PREVIEW_IMAGE, url);
  });
};

/** チャットウィンドウの表示モード (最前面・枠なし/背景透過・クリック透過) を取得する */
export const invokeGetChatWindowMode = (): Promise<ChatWindowMode> => ipcRenderer.invoke(electronEvent.GET_CHAT_WINDOW_MODE);

/** チャットウィンドウの表示モードを変更する。変更後のモードが返る */
export const invokeSetChatWindowMode = (patch: Partial<ChatWindowMode>): Promise<ChatWindowMode> => ipcRenderer.invoke(electronEvent.SET_CHAT_WINDOW_MODE, patch);

/** チャットウィンドウの表示モードの変更 (右クリックメニューからの変更を含む) を購読する。戻り値で購読を解除する */
export const subscribeChatWindowMode = (listener: (mode: ChatWindowMode) => void) => {
  const handler = (_event: any, mode: ChatWindowMode) => listener(mode);
  ipcRenderer.on(electronEvent.CHAT_WINDOW_MODE_UPDATED, handler);
  return () => {
    ipcRenderer.removeListener(electronEvent.CHAT_WINDOW_MODE_UPDATED, handler);
  };
};

/** カメラ列挙で詰まった Video Capture サービスを止める。止めたプロセスの数が返る */
export const invokeRestartVideoCaptureService = (): Promise<number> => ipcRenderer.invoke(electronEvent.RESTART_VIDEO_CAPTURE_SERVICE);

/** リモート操作 (Stream Deck 連携) の受け口の状態を取得する */
export const invokeGetRemoteControlStatus = (): Promise<RemoteControlStatus> => ipcRenderer.invoke(electronEvent.GET_REMOTE_CONTROL_STATUS);

/** リモート操作の受け口の設定 (有効/無効・ポート) を変える。変更後の状態が返る */
export const invokeSetRemoteControlSettings = (patch: Partial<RemoteControlSettings>): Promise<RemoteControlStatus> =>
  ipcRenderer.invoke(electronEvent.SET_REMOTE_CONTROL_SETTINGS, patch);

/** MCP サーバーの状態を取得する */
export const invokeGetMcpStatus = (): Promise<McpStatus> => ipcRenderer.invoke(electronEvent.GET_MCP_STATUS);

/** MCP サーバーの設定 (有効/無効・ポート・変更と操作の許可) を変える。変更後の状態が返る */
export const invokeSetMcpSettings = (patch: Partial<McpSettings>): Promise<McpStatus> => ipcRenderer.invoke(electronEvent.SET_MCP_SETTINGS, patch);

/** MCP サーバーの状態の変化を購読する。戻り値で購読を解除する */
export const subscribeMcpStatus = (listener: (status: McpStatus) => void) => {
  const handler = (_event: any, status: McpStatus) => listener(status);
  ipcRenderer.on(electronEvent.MCP_STATUS_UPDATED, handler);
  return () => {
    ipcRenderer.removeListener(electronEvent.MCP_STATUS_UPDATED, handler);
  };
};

/** リモート操作の受け口の状態の変化 (接続数など) を購読する。戻り値で購読を解除する */
export const subscribeRemoteControlStatus = (listener: (status: RemoteControlStatus) => void) => {
  const handler = (_event: any, status: RemoteControlStatus) => listener(status);
  ipcRenderer.on(electronEvent.REMOTE_CONTROL_STATUS_UPDATED, handler);
  return () => {
    ipcRenderer.removeListener(electronEvent.REMOTE_CONTROL_STATUS_UPDATED, handler);
  };
};

/** ブラウザから書き出した YouTube の Cookie のファイルの中身を取り込む */
export const invokeYoutubeImportCookies = (text: string): Promise<YoutubeCookieImportResult> => ipcRenderer.invoke(electronEvent.YOUTUBE_IMPORT_COOKIES, text);

/** 取り込んだ YouTube の Cookie を消す */
export const invokeYoutubeClearCookies = (): Promise<void> => ipcRenderer.invoke(electronEvent.YOUTUBE_CLEAR_COOKIES);

/** 取り込んだ Cookie で YouTube にログインした状態になっているかを試す */
export const invokeYoutubeTestLogin = (): Promise<YoutubeLoginTestResult> => ipcRenderer.invoke(electronEvent.YOUTUBE_TEST_LOGIN);

/** YouTube のログイン状態を取得する */
export const invokeGetYoutubeLoginState = (): Promise<YoutubeLoginState> => ipcRenderer.invoke(electronEvent.GET_YOUTUBE_LOGIN_STATE);

/** YouTube Data API の API キーの登録状態を取得する (キーそのものは返らない) */
export const invokeGetYoutubeApiKeyState = (): Promise<YoutubeApiKeyState> => ipcRenderer.invoke(electronEvent.GET_YOUTUBE_API_KEY_STATE);

/** YouTube Data API の API キーを登録する */
export const invokeSetYoutubeApiKey = (key: string): Promise<{ ok: boolean; message?: string; state: YoutubeApiKeyState }> =>
  ipcRenderer.invoke(electronEvent.SET_YOUTUBE_API_KEY, key);

/** YouTube Data API の API キーを削除する */
export const invokeClearYoutubeApiKey = (): Promise<YoutubeApiKeyState> => ipcRenderer.invoke(electronEvent.CLEAR_YOUTUBE_API_KEY);

/** 登録した API キーで YouTube Data API を呼べるかを試す */
export const invokeTestYoutubeApiKey = (): Promise<YoutubeApiKeyTestResult> => ipcRenderer.invoke(electronEvent.TEST_YOUTUBE_API_KEY);

/** YouTube のログイン状態の変化を購読する。戻り値で購読を解除する */
export const subscribeYoutubeLoginState = (listener: (state: YoutubeLoginState) => void) => {
  const handler = (_event: any, state: YoutubeLoginState) => listener(state);
  ipcRenderer.on(electronEvent.YOUTUBE_LOGIN_STATE_UPDATED, handler);
  return () => {
    ipcRenderer.removeListener(electronEvent.YOUTUBE_LOGIN_STATE_UPDATED, handler);
  };
};

/** X にログインするウィンドウを開く */
export const invokeXOpenLogin = (): Promise<void> => ipcRenderer.invoke(electronEvent.X_OPEN_LOGIN);

/** X からログアウトする (保存したログイン状態を消す) */
export const invokeXLogout = (): Promise<void> => ipcRenderer.invoke(electronEvent.X_LOGOUT);

/** X のログイン状態を取得する */
export const invokeGetXLoginState = (): Promise<XLoginState> => ipcRenderer.invoke(electronEvent.GET_X_LOGIN_STATE);

/** X のコメント取得に使っている配信ページを表示する */
export const invokeXShowPage = (): Promise<void> => ipcRenderer.invoke(electronEvent.X_SHOW_PAGE);

/** X のログイン状態の変化を購読する。戻り値で購読を解除する */
export const subscribeXLoginState = (listener: (state: XLoginState) => void) => {
  const handler = (_event: any, state: XLoginState) => listener(state);
  ipcRenderer.on(electronEvent.X_LOGIN_STATE_UPDATED, handler);
  return () => {
    ipcRenderer.removeListener(electronEvent.X_LOGIN_STATE_UPDATED, handler);
  };
};

/** チャットウィンドウのユーザー CSS を main 経由でチャットウィンドウへ反映する */
export const sendChatWindowCss = (css: string) => {
  ipcRenderer.send(electronEvent.APPLY_CHAT_WINDOW_CSS, css);
};

export const sendApplyConfig = (config: AppConfig) => {
  ipcRenderer.send(electronEvent.APPLY_CONFIG, config);
};

/** サーバー起動。待ち受けの成否が分かってから resolve する */
export const invokeStartServer = (config: AppConfig): Promise<StartServerResult> => ipcRenderer.invoke(electronEvent.START_SERVER, config);

/** サーバー停止。待ち受けを閉じ終えてから resolve する */
export const invokeStopServer = (): Promise<void> => ipcRenderer.invoke(electronEvent.STOP_SERVER);

export const sendCommentTest = (config: AppConfig) => {
  ipcRenderer.send(electronEvent.COMMENT_TEST, config);
};

export const sendLoadVoicevox = (voicevox: AppConfig['voicevox']) => {
  ipcRenderer.send(electronEvent.LOAD_VOICEVOX, voicevox);
};

export type AutoCreateThreadPreview = {
  ok: boolean;
  error?: string;
  /** 現スレのタイトル */
  currentTitle?: string;
  /** 生成されるタイトル (数字インクリメント後) */
  title?: string;
  name?: string;
  mail?: string;
  body?: string;
};

/** 自動スレ立てのプレビュー (書き込みは行わない)。threadUrl は設定画面で入力中の掲示板URL */
export const invokeAutoCreateThreadPreview = (threadUrl: string): Promise<AutoCreateThreadPreview> => {
  return ipcRenderer.invoke(electronEvent.AUTO_CREATE_THREAD_PREVIEW, threadUrl);
};

/**
 * スレッドブラウザを開く。
 * source には設定画面で入力中の値 (bbs: スレURL / jpnkn: 板ID) を渡す。
 * 適用前でも入力中の掲示板を開けるようにするため。
 */
export const sendOpenThreadBrowser = (mode: 'bbs' | 'jpnkn', source: string) => {
  ipcRenderer.send(electronEvent.OPEN_THREAD_BROWSER, { mode, source });
};
