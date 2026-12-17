import http from 'http';
import path from 'path';
import express, { Request, Response } from 'express';
import cors from 'cors';
import log from 'electron-log';
import { ChatClient } from 'dank-twitch-irc';
import { ApiLiveChat, LiveChat } from './youtube-chat';
import { youtubeSessionRequest } from './youtube-chat/youtubeAuth';
import { getYoutubeApiKey } from './youtube-chat/youtubeApiKey';
import { ipcMain } from 'electron';
import expressWs from 'express-ws';
import { readWavFiles, sleep, escapeHtml, unescapeHtml, decodeNumericCharRefs, removeEmoji, judgeAaMessage, isNihongo, convertUrltoImgTagSrc, normalizeThreadUrl } from './util';
import { filterByAxis } from './sourceFilter';
import { judgeNgWord } from './ngWord';
import { getThreadFirstPost, createThreadOnBoard, getThreadResCount } from './threadBrowser';
import { incrementThreadTitle } from './readBBS/createThread';
import { resolveYomikoTemplate, applyYomikoTemplate } from './yomikoTemplate';
import { splitYomikoText, applyYomikoOmit, parseResNumberList, isYomikoSkippedResNumber } from './speechText';
import { registerExternalApiRoutes } from './externalApi/routes';
import { beginSpeechSession, setSpeechStopHandler, sleepUnlessStopped } from './speechControl';
import { clearRemoteComments, pushRemoteComments } from './remoteControl/comments';
import { pickKnownConfig } from './remoteControl/configSchema';
// レス取得APIをセット
import getRes, { getRes as getBbsResponse, getThreadList, threadUrlToBoardInfo } from './getRes';
import { CommentItem, ImageItem } from './youtube-chat/parser';
import bouyomiChan from './bouyomi-chan';
import VoiceVoxClient, { type VoiceVoxMode } from './voicevox';
import OpenAiTtsClient from './openaiTts';
import { spawn } from 'child_process';
import { electronEvent, StartServerResult } from './const';
import NiconamaComment from './niconama';
import TwicasComment from './twicas';
import JpnknFast from './jpnkn';
import tr from './googletrans';
import CommentIcons from './CommentIcons';
import { recordConnectionError, recordConnectionSuccess, resetAllConnectionErrors, setNotifyCallback } from './connectionErrorNotifier';

/** express の app インスタンス。サーバ起動中のみ値を持ち、STOP_SERVER で null に戻る */
let app: expressWs.Instance['app'] | null = null;

// サーバーをグローバル変数にセットできるようにする（サーバー停止処理のため）。待ち受け中のみ値を持つ
let server: http.Server | null = null;

/**
 * サーバーの起動・停止を1つずつ順に実行するためのキュー。
 * 停止 (待ち受けを閉じる) が終わる前に次の起動が走らないようにする。
 */
let serverLifecycle: Promise<unknown> = Promise.resolve();
const runServerLifecycle = <T>(task: () => Promise<T>): Promise<T> => {
  const result = serverLifecycle.then(task);
  serverLifecycle = result.catch(() => undefined);
  return result;
};

/** 待ち受けに失敗した時に、ユーザーに見せる文言 */
const listenErrorMessage = (err: NodeJS.ErrnoException, port: number): string => {
  switch (err.code) {
    case 'EADDRINUSE':
      return `ポート ${port} はほかのアプリが使っています。そのアプリを終了するか、待ち受けポートを変えてから起動してください。`;
    case 'EACCES':
      return `ポート ${port} で待ち受ける権限がありません。待ち受けポートを変えてから起動してください。`;
    default:
      return `ポート ${port} で待ち受けられませんでした (${err.code ?? err.message})。`;
  }
};

/**
 * 指定したポートで待ち受け、listening / error のどちらかが起きるまで待つ。
 * express-ws の WebSocketServer は http サーバーの error をそのまま emit し直すため、
 * そちらにもリスナーを付けておかないと、待ち受けの失敗が uncaughtException になる。
 */
const listenServer = (instance: expressWs.Instance, port: number): Promise<http.Server> =>
  new Promise((resolve, reject) => {
    const wss = instance.getWss();
    const onWssError = (err: Error) => log.error('[startServer] websocket server error', err);
    wss.on('error', onWssError);
    const httpServer = instance.app.listen(port);
    const onError = (err: Error) => {
      httpServer.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.removeListener('error', onError);
      // 待ち受け開始後のエラーは記録だけする
      httpServer.on('error', (err) => log.error('[startServer] http server error', err));
      resolve(httpServer);
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
  });

/**
 * 待ち受けを閉じ、配信画面などからの接続も切る。
 * ws の close() は接続中のクライアントを切らないので、terminate してから閉じる。
 */
const closeServer = async () => {
  const httpServer = server;
  const wss = aWss;
  server = null;
  if (wss) {
    for (const client of wss.clients) client.terminate();
    wss.close();
  }
  displayClients.clear();
  if (!httpServer?.listening) return;
  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
    // keep-alive で残っている HTTP 接続も切る (close() は接続が残っていると callback を呼ばない)
    httpServer.closeAllConnections();
  });
};

/** 棒読みちゃんインスタンス (getBouyomi で今の設定に合わせて作る) */
let bouyomi: bouyomiChan | undefined;
/** bouyomi を作った時のポート */
let bouyomiPortInUse = 0;

/**
 * 今の設定の棒読みちゃんに送る部品。無い時やポートが変わった時は作り直す。
 * サーバー起動時にだけ作ると、起動中に読み子を棒読みちゃんに切り替えて「適用」した時に部品が無く、
 * 読み上げが届かなかった。棒読みちゃんへは送るたびにつなぐので、作り直しても困ることはない
 */
const getBouyomi = (): bouyomiChan | undefined => {
  const port = globalThis.config?.bouyomiPort;
  if (!port) return undefined;
  if (!bouyomi || bouyomiPortInUse !== port) {
    bouyomi = new bouyomiChan({ port });
    bouyomiPortInUse = port;
  }
  // 音量 0 はコンストラクタでは無視されるので、ここで合わせる
  bouyomi.setVolume(globalThis.config.bouyomiVolume);
  return bouyomi;
};

/**
 * 読み上げ音量 (bouyomiVolume: -1〜100) を、unacast 内で鳴らす読み子 (VOICEVOX・OpenAI 互換 TTS) の音量 (0〜100) にする。
 * -1 (棒読みちゃん側の設定に従う) は、従う先が無いので 100 にする
 */
const audioVolumeOf = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? (v < 0 ? 100 : Math.min(100, v)) : 50);

/** VoiceVoxインスタンス */
let voiceVox: VoiceVoxClient;

/** OpenAI 互換 TTS の読み子。設定は読み上げのたびに globalThis.config から読む */
const openAiTts = new OpenAiTtsClient();

/** スレッド定期取得実行するか */
let threadIntervalEvent = false;

/** キュー処理実行するか */
let isExecuteQue = false;

/** 接続中の全WebSocket (express-ws の共有プール。/ws と /api/ws の両方が含まれる) */
let aWss: ReturnType<expressWs.Instance['getWss']>;

/**
 * 配信画面 (OBS ブラウザソース等) 向けの /ws に接続している WebSocket だけを保持する集合。
 * sendDom 等のブロードキャストはここに対してだけ行い、外部入力用 /api/ws の接続には流さない。
 */
const displayClients: Set<import('ws').WebSocket> = new Set();

/** 配信画面 (OBS のブラウザソースなど) の接続数 */
export const getDisplayClientCount = () => displayClients.size;

let serverId = 0;

/**
 * VOICEVOX の読み込み(Rendererからの要求による)
 */
const loadVoiceVox = async (config_voicevox: (typeof config)['voicevox'], force = false) => {
  if (!voiceVox || voiceVox.mode === 'none' || force) {
    voiceVox = new VoiceVoxClient({ path: config_voicevox.path, engineUrl: config_voicevox.engineUrl });
    // DLL が読めない場合はエンジン HTTP API へのフォールバックを試す
    await voiceVox.init();
  } else if (!voiceVox.available) {
    // 一度つながった後に切れた (VOICEVOX アプリが終了した) 場合は、話者や音量の設定を残したままつなぎ直す
    await voiceVox.init();
  }
  sendVoiceVoxConfig(config_voicevox.speakerAndStyle);
};

/** VOICEVOX の接続状態と話者の一覧を設定画面に知らせる */
const sendVoiceVoxConfig = (speakerAndStyle: string | undefined) => {
  if (!voiceVox) return;
  const configuration = {
    path: voiceVox.path,
    available: voiceVox.available,
    mode: voiceVox.mode,
    speakerAndStyle,
    speakers: voiceVox.speakers.reduce((state: { speaker: string; style: string }[], speaker) => {
      return state.concat(
        speaker.styles.map((style) => {
          return { speaker: speaker.name, style: style.name };
        }),
      );
    }, []),
  };
  globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_VOICEVOX_CONFIG, configuration);
};

export type VoiceVoxState = {
  /** つながっているか (まだ読み込んでいない時も false) */
  connected: boolean;
  /** 接続方式。dll-*: VOICEVOX CORE を直接使う, http: VOICEVOX エンジン (アプリの起動が必要), none: つながっていない */
  mode: VoiceVoxMode;
};

/** 最後に VOICEVOX へのつなぎ直しを試した時刻 */
let lastVoiceVoxReconnectAt = 0;
/** つながらない間は、この間隔より短くはつなぎ直しを試さない (応答しない URL で読み上げのたびに待たないように) */
const VOICEVOX_RECONNECT_INTERVAL_MS = 10 * 1000;

/**
 * VOICEVOX の接続状態を確かめ直す (変わるのはエンジン HTTP API 接続だけ。DLL 接続は切れない)。
 * - つながっていたのに応答しなければ、つながっていない状態にする
 * - つながっていなければ、つなぎ直しを試す (前回から VOICEVOX_RECONNECT_INTERVAL_MS 以上たっていれば)
 * 状態が変わったら設定画面にも知らせる。今つながっているかを返す
 */
const refreshVoiceVoxConnection = async (): Promise<boolean> => {
  if (!voiceVox) return false;
  const before = voiceVox.available;
  if (before) {
    await voiceVox.isReachable();
  } else if (Date.now() - lastVoiceVoxReconnectAt >= VOICEVOX_RECONNECT_INTERVAL_MS) {
    lastVoiceVoxReconnectAt = Date.now();
    await voiceVox.init();
  }
  if (voiceVox.available !== before) {
    log.info(`[voicevox] 接続状態が変わりました: ${before ? 'つながっている' : 'つながっていない'} → ${voiceVox.available ? 'つながっている' : 'つながっていない'}`);
    sendVoiceVoxConfig(globalThis.config?.voicevox?.speakerAndStyle);
  }
  return voiceVox.available;
};

/** VOICEVOX の接続状態。エンジン HTTP API 接続では、応答を確かめ直してから返す */
export const getVoiceVoxState = async (): Promise<VoiceVoxState> => {
  const connected = await refreshVoiceVoxConnection();
  return { connected, mode: connected ? voiceVox.mode : 'none' };
};

/** VOICEVOX の話者とスタイルの一覧を返す。つながっていなければ、設定の場所につなぎ直してから返す (つながらなければ空) */
export const getVoiceVoxSpeakers = async (cfg: Pick<(typeof globalThis)['config'], 'voicevox' | 'bouyomiVolume'>) => {
  // つながっていることになっていても、エンジンが終了していれば一覧は使えないので確かめ直す
  if (voiceVox?.available) await refreshVoiceVoxConnection();
  if (!voiceVox?.available) {
    const loading = loadVoiceVox(cfg.voicevox);
    // loadVoiceVox は話者と音量を設定しないので、ここで合わせる (サーバー起動中なら次の読み上げから使われる)
    voiceVox.speaker = cfg.voicevox.speakerAndStyle;
    voiceVox.volume = audioVolumeOf(cfg.bouyomiVolume);
    await loading;
  }
  return voiceVox.speakers.map((speaker) => ({ speaker: speaker.name, styles: speaker.styles.map((style) => style.name) }));
};

ipcMain.on(electronEvent.LOAD_VOICEVOX, async (event: any, config_voicevox: (typeof config)['voicevox']) => {
  loadVoiceVox(config_voicevox, false);
});

/**
 * 設定の適用
 */
ipcMain.on(electronEvent.APPLY_CONFIG, async (event: any, config: (typeof globalThis)['config']) => {
  log.info('[apply-config] start');
  log.info(pickKnownConfig(config));

  // スレURLの表記補正 (l50 / 127n- 等のレス範囲表記を除去)。renderer 側でも補正するが、
  // 旧設定の持ち込み等に備えて main 側でも通す
  config.url = normalizeThreadUrl(config.url ?? '');

  // サーバー起動前に「適用」を押された場合 globalThis.config は未初期化なので、
  // 差分判定は optional chaining で安全に取り、未初期化なら「全部新規」とみなす。
  const oldConfig = globalThis.config;
  const isChangedUrl = oldConfig?.url !== config.url;
  const isChangeSePath = oldConfig?.sePath !== config.sePath;
  globalThis.config = config;

  // 着信音のパス
  if (isChangeSePath) {
    await findSeList();
  }

  // initメッセージ
  resetInitMessage();

  // iconを設定
  globalThis.electron.iconList = new CommentIcons({
    bbs: config.iconDirBbs,
    youtube: config.iconDirYoutube,
    twitch: config.iconDirTwitch,
    niconico: config.iconDirNiconico,
    twitcasting: config.iconDirTwitcasting,
    stt: config.iconDirStt,
    external: config.external?.iconDir ?? '',
  });

  // スレのURLが変わった。サーバー起動中のみ chat ウィンドウへの反映を行う。
  // (起動前に「適用」を押した場合は config の保存だけで十分で、ここで前回スレの
  //  最新レスを chat に流すと「サーバー起動してないのにレスが出る」状態になる)
  if (isChangedUrl && config.url && app) {
    // 新スレを取得 (定期取得と同時に走り得るので使い捨ての読み込みモジュールで取る)
    const ret = await getBbsResponse(globalThis.config.url, NaN, true);
    log.debug(ret);
    if (ret.length === 0) {
      globalThis.electron.mainWindow.webContents.send(electronEvent.SHOW_ALERT, '掲示板URLがおかしそうです');
      return;
    }
    globalThis.electron.threadNumber = Number(ret[ret.length - 1].number);
    log.info(`[apply-config] new res num is ${globalThis.electron.threadNumber}`);
    // チャットウィンドウとブラウザに、末尾のスレだけ反映する
    sendDom([ret[ret.length - 1]]);

    // スレタイ更新
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'bbs', category: 'title', message: ret[0].threadTitle });
  }

  // VOICE VOX 関連
  if (config.typeYomiko === 'voicevox' || config.typeYomikoStt === 'voicevox') {
    // VOICEVOX 利用の場合のみ
    if (oldConfig?.voicevox?.path !== config.voicevox?.path || oldConfig?.voicevox?.engineUrl !== config.voicevox?.engineUrl) {
      // VOICEVOX 読み込み先パス・エンジンURLが変わっていれば強制読み込み直し
      loadVoiceVox(config.voicevox, true);
    } else {
      // パスが変わっていない場合は未読み込みの時だけ読み込む
      loadVoiceVox(config.voicevox, false);
    }
  }
  if (voiceVox) {
    voiceVox.speaker = config.voicevox?.speakerAndStyle || '';
    voiceVox.volume = audioVolumeOf(config.bouyomiVolume);
  }
  // 読み子を棒読みちゃんに切り替えた時やポートを変えた時も、次の読み上げから今の設定で送る (getBouyomi)
  if (bouyomi) bouyomi.setVolume(config.bouyomiVolume);
});

/**
 * サーバー起動
 */
const startServer = async (config: (typeof globalThis)['config']): Promise<StartServerResult> => {
  if (server) {
    log.warn('[startServer] already running');
    return { ok: false, message: 'サーバーはすでに起動しています。' };
  }

  globalThis.electron.chatWindow.webContents.send(electronEvent.CLEAR_COMMENT);
  globalThis.electron.translateWindow.webContents.send(electronEvent.CLEAR_COMMENT);
  clearRemoteComments();
  globalThis.electron.threadNumber = 0;
  globalThis.electron.commentQueueList = [];
  resetAllConnectionErrors();
  // 連続通信エラー検知の通知出力先 (チャットウィンドウ) を登録。配信画面/SE/読み上げには出さない
  setNotifyCallback((notif) => sendDomForChatWindow([notif]));
  serverId = new Date().getTime();

  const expressApp = express();
  expressApp.use(cors());
  const expressInstance = expressWs(expressApp);
  app = expressInstance.app;
  aWss = expressInstance.getWss();

  app.set('view engine', 'ejs');
  // viewディレクトリの指定
  app.set('views', path.resolve(__dirname, '../../views'));

  // スレURLの表記補正 (l50 / 127n- 等のレス範囲表記を除去)
  config.url = normalizeThreadUrl(config.url ?? '');

  // 設定情報をグローバル変数へセットする
  globalThis.config = config;

  log.debug('[startServer]設定値 = ');
  log.debug(pickKnownConfig(globalThis.config));

  // 指定したポートで待ち受け開始。コメントの取得などを始める前に成否を確かめ、
  // 失敗した時は何も始めずに、起動していない状態へ戻して理由を返す。
  // (ルートは待ち受け開始後に足しても有効。express-ws の upgrade 処理も登録順に依らない)
  try {
    server = await listenServer(expressInstance, config.port);
    log.debug('[startServer] start server on port:' + config.port);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    log.error(`[startServer] listen failed on port:${config.port}`, err);
    aWss.close();
    app = null;
    setNotifyCallback(null);
    return { ok: false, message: listenErrorMessage(err, config.port) };
  }

  app.get('/', (req: Request, res: Response) => {
    res.render('server', config);
    req.connection.end();
  });

  // サーバー設定のIF。LAN の他の PC からも読めるので、配信画面 (public/js/readThread.js) が使う項目だけを返す
  app.get('/config', (_req: Request, res: Response) => {
    const { dispSort, wordBreak, dispType, initMessage } = globalThis.config;
    res.send(JSON.stringify({ dispSort, wordBreak, dispType, initMessage }));
  });

  // 静的コンテンツはpublicディレクトリの中身を使用するという宣言
  app.use(express.static(path.resolve(__dirname, '../../public')));

  // 2ch互換掲示板の取得
  app.use('/getRes', getRes);

  // iconを設定
  globalThis.electron.iconList = new CommentIcons({
    bbs: globalThis.config.iconDirBbs,
    youtube: globalThis.config.iconDirYoutube,
    twitch: globalThis.config.iconDirTwitch,
    niconico: globalThis.config.iconDirNiconico,
    twitcasting: globalThis.config.iconDirTwitcasting,
    stt: globalThis.config.iconDirStt,
    external: globalThis.config.external?.iconDir ?? '',
  });

  // 各種アイコンをホストするためのパスを設定。
  // 起動中に設定の変更 (MCP サーバーなどから) でフォルダが変わることがあるので、要求のたびに今のフォルダを見る
  const iconDirKeys = {
    '/bbs': 'bbsIconDir',
    '/youtube': 'youtubeIconDir',
    '/twitch': 'twitchIconDir',
    '/niconico': 'niconicoIconDir',
    '/twitcasting': 'twitcastingIconDir',
    '/stt': 'sttIconDir',
    '/external': 'externalIconDir',
  } as const;
  for (const [urlPath, key] of Object.entries(iconDirKeys)) {
    app.use(urlPath, (req, res, next) => {
      const dir = globalThis.electron.iconList[key];
      if (dir) express.static(dir)(req, res, next);
      else next();
    });
  }

  // SEを取得する
  if (globalThis.config.sePath) {
    findSeList();
  }

  // Twitchに接続
  if (globalThis.config.twitchId) {
    startTwitchChat();
  }

  // Youtubeチャット
  if (globalThis.config.youtubeId || globalThis.config.youtubeLiveId) {
    startYoutubeChat();
  }

  // ニコ生
  if (globalThis.config.niconicoId) {
    const nico = new NiconamaComment({ userId: globalThis.config.niconicoId });
    globalThis.electron.niconicoChat = nico;
    nico.on('start', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'niconico', category: 'status', message: `connection waiting` });
    });

    nico.on('wait', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'niconico', category: 'status', message: `wait for starting boradcast` });
    });

    nico.on('open', (event) => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'niconico',
        category: 'status',
        message: `ok No=${event.number}`,
      });
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'niconico',
        category: 'liveId',
        message: `${event.liveId}`,
      });
    });

    // 接続直後の過去コメントは chat ウィンドウだけに出力 (配信画面/SE/読み上げには出さない)
    nico.on('firstComment', (comments) => {
      let list: UserComment[] = comments.map((item) => {
        return {
          name: item.name,
          number: item.number,
          imgUrl: globalThis.electron.iconList.getNiconico(),
          text: item.comment,
          type: 'comment',
          from: 'niconico',
          isAnonymous: item.isAnonymous,
        } as UserComment;
      });
      if (!globalThis.config.dispSort) {
        list = list.reverse();
      }
      sendDomForChatWindow(list);
    });

    nico.on('comment', (event) => {
      recordConnectionSuccess('niconico');
      globalThis.electron.commentQueueList.push({
        imgUrl: globalThis.electron.iconList.getNiconico(),
        number: event.number,
        name: event.name,
        text: event.comment,
        type: 'comment',
        from: 'niconico',
        isAnonymous: event.isAnonymous,
      });
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'niconico',
        category: 'status',
        message: `ok No=${event.number}`,
      });
    });
    // 切断とか枠終了とか
    nico.on('end', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'niconico',
        category: 'status',
        message: `disconnect`,
      });
    });
    nico.on('error', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'niconico', category: 'status', message: `error` });
      recordConnectionError('niconico');
    });
    nico.start();
  }

  // ツイキャス
  if (globalThis.config.twitcastingId) {
    const twicas = new TwicasComment({ userId: globalThis.config.twitcastingId });
    globalThis.electron.twitcastingChat = twicas;
    twicas.on('start', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitcasting', category: 'status', message: `connection waiting` });
    });

    twicas.on('wait', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitcasting', category: 'status', message: `wait for starting boradcast` });
    });

    twicas.on('open', (event) => {
      recordConnectionSuccess('twitcasting');
      const message = event.number ? `ok No=${event.number}` : 'ok';
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'twitcasting',
        category: 'status',
        message: message,
      });
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'twitcasting',
        category: 'liveId',
        message: `${event.liveId}`,
      });
    });
    // 初期チャット受信
    twicas.on('firstComment', (comments) => {
      let list: UserComment[] = comments.map((item) => {
        return {
          name: item.name,
          number: item.number,
          imgUrl: item.imgUrl,
          text: item.comment,
        } as UserComment;
      });
      if (!globalThis.config.dispSort) {
        list = list.reverse();
      }
      // チャットウィンドウだけに出力
      sendDomForChatWindow(list);
    });
    twicas.on('comment', (event) => {
      recordConnectionSuccess('twitcasting');
      globalThis.electron.commentQueueList.push({
        imgUrl: event.imgUrl,
        number: event.number,
        name: event.name,
        text: event.comment,
        type: 'comment',
        from: 'twitcasting',
      });
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'twitcasting',
        category: 'status',
        message: `ok No=${event.number}`,
      });
    });

    twicas.on('gift', (event) => {
      globalThis.electron.commentQueueList.push({
        imgUrl: event.imgUrl,
        name: event.name,
        text: event.comment,
        gift: event.gift,
        type: 'gift',
        from: 'twitcasting',
      });
    });

    // 切断とか枠終了とか
    twicas.on('end', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'twitcasting',
        category: 'status',
        message: `disconnect`,
      });
    });
    twicas.on('error', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitcasting', category: 'status', message: `error` });
      recordConnectionError('twitcasting');
    });
    twicas.start();
  }

  // jpnkn
  if (globalThis.config.jpnknFastBoardId) {
    const jpn = new JpnknFast(globalThis.config.jpnknFastBoardId);
    globalThis.electron.jpnknFast = jpn;
    // 板のデフォルトネームを取得しておく (匿名判定用)
    void (async () => {
      try {
        const info = await threadUrlToBoardInfo(`https://bbs.jpnkn.com/${globalThis.config.jpnknFastBoardId}/`);
        globalThis.electron.jpnknDefaultName = info.status === 'ok' ? info.defaultName : '';
        log.info(`[jpnknDefaultName] "${globalThis.electron.jpnknDefaultName}"`);
      } catch (e) {
        log.error(e);
        globalThis.electron.jpnknDefaultName = '';
      }
    })();
    jpn.on('start', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'jpnkn', category: 'status', message: `connection waiting` });
    });

    jpn.on('open', () => {
      recordConnectionSuccess('jpnkn');
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'jpnkn',
        category: 'status',
        message: `ok`,
      });
    });

    jpn.on('comment', (event) => {
      recordConnectionSuccess('jpnkn');
      // 匿名判定: 板のデフォルトネームと一致するか (取得できていなければ判定不能)
      const jpnknDefaultName = globalThis.electron.jpnknDefaultName;
      const isAnonymous = jpnknDefaultName && typeof event.name === 'string' ? event.name.trim() === jpnknDefaultName.trim() : undefined;
      globalThis.electron.commentQueueList.push({ ...event, imgUrl: globalThis.electron.iconList.getBbs(), isAnonymous });
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'jpnkn',
        category: 'status',
        message: `ok No=${event.number}`,
      });
    });
    // 切断とか枠終了とか
    jpn.on('end', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
        commentType: 'jpnkn',
        category: 'status',
        message: `disconnect`,
      });
    });
    jpn.on('error', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'jpnkn', category: 'status', message: `error` });
      recordConnectionError('jpnkn');
    });
    jpn.start();
  }

  // 棒読みちゃんに送る部品は、読み上げる時に今の設定で用意する (getBouyomi)

  // VoiceVox 接続
  if (config.typeYomiko === 'voicevox' || config.typeYomikoStt === 'voicevox') {
    if (config.voicevox) {
      if (!voiceVox?.available) {
        voiceVox = new VoiceVoxClient({
          path: config.voicevox.path,
          engineUrl: config.voicevox.engineUrl,
          speaker: config.voicevox.speakerAndStyle,
          volume: audioVolumeOf(config.bouyomiVolume),
        });
        // DLL が読めない場合はエンジン HTTP API へのフォールバックを試す
        await voiceVox.init();
      } else {
        voiceVox.speaker = config.voicevox.speakerAndStyle;
        voiceVox.volume = audioVolumeOf(config.bouyomiVolume);
      }
    }
  }

  // Local SpeechToText
  if (globalThis.config.sherpaStt && globalThis.config.sherpaStt.enable) {
    const stt = globalThis.electron.sherpaStt;
    stt.name = globalThis.config.sherpaStt.name;
    stt.inputDevice = globalThis.config.sherpaStt.inputDevice;
    stt.start();
  }

  // レス取得定期実行
  threadIntervalEvent = true;
  getResInterval(serverId);

  // キュー処理の開始
  isExecuteQue = true;
  taskScheduler(serverId);
  if (globalThis.config.translate.enable) {
    globalThis.electron.translateWindow.show();
    globalThis.electron.translateWindow.focus();
    translateTaskScheduler(serverId);
  }

  /**
   * 配信画面 (OBS ブラウザソース等) との WebSocket。
   *
   * - サーバ側 → ブラウザ: sendDom() 内で displayClients.forEach(c => c.send(...)) で
   *   コメント DOM を全 client にブロードキャストする (出力方向のメイン経路)。
   * - ブラウザ側 → サーバ: 接続維持のため定期 ping を送ってくる (public/js/readThread.js)。
   *   pong を返すだけで、データは受け取らない。
   *
   * 受信用 /api/ws の接続まで巻き込まないよう、broadcast 対象はこのハンドラで管理する
   * displayClients 集合に限定する。aWss.clients は両 path を含むため使わない。
   * 外部ツールからの受信は別パス /api/ws で行う (registerExternalApiRoutes)。
   */
  app.ws('/ws', (ws) => {
    displayClients.add(ws);
    ws.on('message', (message) => {
      log.debug('Received: ' + message.toString());
      if (message.toString() === 'ping') {
        ws.send('pong');
      }
    });

    ws.on('close', () => {
      displayClients.delete(ws);
      log.debug('I lost a client');
    });
  });

  // 外部ツールからの受信用エンドポイント (POST /api/comments と WS /api/ws)。
  // 上の /ws (配信画面向け出力) とは方向が逆なので別パスで分離している。
  registerExternalApiRoutes(app);

  return { ok: true };
};

/**
 * サーバー起動。待ち受けの成否を確かめてから結果を返す
 */
ipcMain.handle(electronEvent.START_SERVER, (_event, config: (typeof globalThis)['config']): Promise<StartServerResult> => runServerLifecycle(() => startServer(config)));

ipcMain.on(electronEvent.COMMENT_TEST, async (event: any, config: (typeof globalThis)['config'], test?: CommentTestOptions) => {
  globalThis.config = config;
  return commentTest(test);
});

/** テストのコメントの名前と本文。空ならいつもの名前と、決まった文からランダムに選んだ本文 */
export type CommentTestOptions = { name?: string; text?: string };

const commentTest = async (test?: CommentTestOptions) => {
  // コメントテスト
  try {
    const textList = [
      'ﾃｽﾃｽｗｗｗｗｗｗｗｗｗｗｗｗｗｗｗｗｗｗｗ',
      '∈(･ω･)∋ ﾀﾞﾑｰ',
      'おめーらいつまで経っても<br/>ピアキャストかよ',
      "Hello everyone!<br/>I'm Unacast<br/><br/>Yes.",
    ];
    // 入力された本文は HTML として扱わず、改行だけ <br/> にする (普段のコメントと同じ形)
    const text = test?.text?.trim() ? escapeHtml(test.text.trim()).replace(/\r?\n/g, '<br/>') : textList[Math.floor(Math.random() * textList.length)];
    sendDom([
      {
        id: '100',
        name: test?.name?.trim() ? escapeHtml(test.name.trim()) : 'ななしさん',
        text: text,
        imgUrl: '/img/unacast.png',
        type: 'comment',
        from: 'bbs',
        // テストコメントは配信画面の sourceFilter 設定に関わらず常に出す
        bypassFilter: true,
      },
    ]);
  } catch (e) {
    log.debug(e);
  }
};

export const findSeList = async () => {
  try {
    if (globalThis.config.sePath) {
      const list = await readWavFiles(globalThis.config.sePath);
      globalThis.electron.seList = list.map((file) => `${globalThis.config.sePath}/${file}`);
      log.debug(`SE files = ${globalThis.electron.seList.length}`);
    } else {
      globalThis.electron.seList = [];
    }
  } catch (e) {
    globalThis.electron.mainWindow.webContents.send(electronEvent.SHOW_ALERT, '着信音のパスがおかしそうです');
  }
};

/**
 * Twitchチャットに接続
 * @description 再接続処理はライブラリが勝手にやってくれる
 */
const startTwitchChat = async () => {
  try {
    const twitchChat = new ChatClient();
    twitchChat.connect();
    twitchChat.join(globalThis.config.twitchId);
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: 'wait live' });

    // 接続完了
    twitchChat.on('ready', () => {
      recordConnectionSuccess('twitch');
      log.debug('[Twitch] Successfully connected to chat');
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: 'ok' });
    });

    // チャット受信
    twitchChat.on('PRIVMSG', (msg) => {
      recordConnectionSuccess('twitch');
      log.info('[Twitch] comment received');
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: 'ok' });

      // log.info(JSON.stringify(msg, null, '  '));
      const imgUrl = globalThis.electron.iconList.getTwitch();
      const name = escapeHtml(msg.displayName);
      let text = escapeHtml(msg.messageText);
      // エモートを画像タグにする。alt にエモートの名前を入れておく
      // (画像を出せない所、例えば Stream Deck のコメント表示では、この名前を文字で出す)
      if (globalThis.config.emoteAnimation) {
        msg.emotes.map((emote) => {
          text = text.replace(
            emote.code,
            `<img src="https://static-cdn.jtvnw.net/emoticons/v2/${emote.id}/default/light/${globalThis.config.emoteSize}.0" alt="${escapeHtml(emote.code)}" />`,
          );
        });
      } else {
        msg.emotes.map((emote) => {
          text = text.replace(emote.code, `<img src="https://static-cdn.jtvnw.net/emoticons/v1/${emote.id}/${globalThis.config.emoteSize}.0" alt="${escapeHtml(emote.code)}" />`);
        });
      }

      globalThis.electron.commentQueueList.push({ imgUrl, name, text, type: 'comment', from: 'twitch' });
    });
    globalThis.electron.twitchChat = twitchChat;

    // なんかエラーがあった
    twitchChat.on('error', (event) => {
      log.error(`[Twitch] ${JSON.stringify(event)}`);
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: 'error!' });
      recordConnectionError('twitch');
    });

    twitchChat.on('close', () => {
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: 'connection end' });
      recordConnectionError('twitch');
    });
  } catch (e) {
    log.error(e);
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: 'error!' });
    recordConnectionError('twitch');
  }
};

/** Youtubeチャットに接続 */
const startYoutubeChat = async () => {
  try {
    log.info('[Youtube Chat] connect started');
    const target = globalThis.config.youtubeLiveId ? { liveId: globalThis.config.youtubeLiveId } : { channelId: globalThis.config.youtubeId };
    if (globalThis.config.youtubeFetchMethod === 'api') {
      // YouTube Data API (利用者が登録した API キー) で取得する
      const apiKey = getYoutubeApiKey();
      if (!apiKey) {
        log.warn('[Youtube Chat] API キーが登録されていません');
        globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, {
          commentType: 'youtube',
          category: 'status',
          message: 'error! YouTube Data API の API キーが登録されていません。設定の Youtube の鍵のボタンから登録してください',
        });
        recordConnectionError('youtube');
        return;
      }
      const intervalSec = Number(globalThis.config.youtubeApiInterval);
      const intervalMs = (Number.isFinite(intervalSec) ? Math.min(Math.max(intervalSec, 5), 120) : 10) * 1000;
      log.info(`[Youtube Chat] YouTube Data API で取得します (interval=${intervalMs / 1000}s)`);
      globalThis.electron.youtubeChat = new ApiLiveChat({ ...target, apiKey }, intervalMs);
    } else {
      // ログイン中 (Cookie を取り込み済み) なら、取り込んだ Cookie のセッションで YouTube に要求する
      globalThis.electron.youtubeChat = new LiveChat({ ...target, request: youtubeSessionRequest });
    }
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: 'wait live' });

    // 接続開始イベント
    globalThis.electron.youtubeChat.on('start', (liveId: string) => {
      recordConnectionSuccess('youtube');
      log.info(`[Youtube Chat] connected liveId = ${liveId}`);
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'liveid', message: liveId });
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: 'ok' });
    });
    // 接続終了イベント
    globalThis.electron.youtubeChat.on('end', () => {
      log.info('[Youtube Chat] disconnect');
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: 'connection end' });
    });

    const createYoutubeComment = async (comment: CommentItem): Promise<UserComment> => {
      // log.info(JSON.stringify(comment, null, '  '));
      let icon: string = globalThis.electron.iconList.youtubeIconDir ? globalThis.electron.iconList.getYoutube() : '';
      const thumbnail = comment.author.thumbnail?.url ?? '';
      if (!icon && thumbnail) {
        try {
          icon = thumbnail;
        } catch (e) {
          log.warn(e);
        }
      }
      if (!icon) {
        icon = globalThis.electron.iconList.getYoutubeLogo();
      }
      const imgUrl = icon;
      const name = escapeHtml(comment.author.name);
      // 絵文字と結合する
      let text = '';
      for (const message of comment.message) {
        const txtItem = (message as { text: string }).text;
        if (txtItem) {
          text += escapeHtml(txtItem);
        } else {
          const imageItem = message as ImageItem;
          // alt に絵文字の名前 (:smile: など) を入れておく (画像を出せない所では、この名前を文字で出す)
          text += `<img src="${imageItem.url}" width="${24}" height="${24}" alt="${escapeHtml(imageItem.alt ?? '')}" />`;
        }
      }
      // const text = escapeHtml((comment.message[0] as any).text);
      return { imgUrl, name, text, type: 'comment', from: 'youtube' };
    };
    // 初期チャット受信
    globalThis.electron.youtubeChat.on('firstComment', (comment: CommentItem) => {
      recordConnectionSuccess('youtube');
      log.info('[Youtube] comment received');
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: 'ok' });
      // チャットウィンドウだけに出力
      createYoutubeComment(comment).then((data) => sendDomForChatWindow([data]));
    });

    // チャット受信
    globalThis.electron.youtubeChat.on('comment', (comment: CommentItem) => {
      recordConnectionSuccess('youtube');
      log.info('[Youtube] comment received');
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: 'ok' });
      createYoutubeComment(comment).then((data) => globalThis.electron.commentQueueList.push(data));
    });

    // 何かエラーがあった
    globalThis.electron.youtubeChat.on('error', (err: Error) => {
      log.error(`[Youtube Chat] ${err.message}`);
      globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: `error! ${err.message}` });
      recordConnectionError('youtube');
    });

    globalThis.electron.youtubeChat.start();
  } catch (e) {
    // たぶんここには来ない
    log.error(e);
  }
};

/**
 * サーバー停止
 */
const stopServer = async () => {
  log.debug('[startServer] server stop');
  // 待ち受けを閉じ始める。閉じ終わるのを待つのは、ほかの停止処理を済ませた後 (この関数の最後)
  const closing = closeServer();
  app = null;

  // キュー処理停止
  isExecuteQue = false;
  globalThis.electron.commentQueueList = [];

  // レス取得の停止
  threadIntervalEvent = false;
  globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'bbs', category: 'title', message: `` });
  globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'bbs', category: 'status', message: `connection end` });

  // Twitchチャットの停止
  if (globalThis.electron.twitchChat) {
    globalThis.electron.twitchChat.close();
    globalThis.electron.twitchChat.removeAllListeners();
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitch', category: 'status', message: `connection end` });
  }

  // Youtubeチャットの停止
  if (globalThis.electron.youtubeChat) {
    globalThis.electron.youtubeChat.stop();
    globalThis.electron.youtubeChat.removeAllListeners();
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'status', message: `connection end` });
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'youtube', category: 'liveId', message: `none` });
  }

  // ニコ生チャットの停止
  if (globalThis.electron.niconicoChat) {
    globalThis.electron.niconicoChat.stop();
    globalThis.electron.niconicoChat.removeAllListeners();
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'niconico', category: 'status', message: `connection end` });
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'niconico', category: 'liveId', message: `none` });
  }

  // ツイキャスチャットの停止
  if (globalThis.electron.twitcastingChat) {
    globalThis.electron.twitcastingChat.stop();
    globalThis.electron.twitcastingChat.removeAllListeners();
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitcasting', category: 'status', message: `connection end` });
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'twitcasting', category: 'liveId', message: `none` });
  }

  // jpnkn Fastインターフェース
  if (globalThis.electron.jpnknFast) {
    globalThis.electron.jpnknFast.stop();
    globalThis.electron.jpnknFast.removeAllListeners();
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'jpnkn', category: 'status', message: `connection end` });
  }

  // Local Speech To Textインターフェース
  if (globalThis.electron.sherpaStt) {
    globalThis.electron.sherpaStt.stop();
  }

  // 連続通信エラー検知の停止 (停止後に飛んでくる close 等で誤通知しないよう callback も外す)
  setNotifyCallback(null);
  resetAllConnectionErrors();

  // ポートを放し終えてから返す (直後の起動で EADDRINUSE にならないように)
  await closing;
  log.debug('[startServer] server stopped');
};

/**
 * サーバー停止。待ち受けを閉じ終えてから resolve する
 */
ipcMain.handle(electronEvent.STOP_SERVER, (): Promise<void> => runServerLifecycle(stopServer));

/** デフォルトネームを取得済みのスレURL (スレが変わった時だけ再取得するためのガード) */
let bbsDefaultNameFetchedFor = '';

/**
 * bbs 板のデフォルトネーム (SETTING.TXT の BBS_NONAME_NAME) を取得してキャッシュする。
 * bbs レスの匿名判定 (getRes.ts) が参照する。
 */
const refreshBbsDefaultName = async (threadUrl: string) => {
  if (!threadUrl || bbsDefaultNameFetchedFor === threadUrl) return;
  bbsDefaultNameFetchedFor = threadUrl;
  try {
    const info = await threadUrlToBoardInfo(threadUrl);
    globalThis.electron.bbsDefaultName = info.status === 'ok' ? info.defaultName : '';
    log.info(`[bbsDefaultName] "${globalThis.electron.bbsDefaultName}"`);
  } catch (e) {
    log.error(e);
    globalThis.electron.bbsDefaultName = '';
  }
};

/**
 * レス取得のループを続けてよいか。サーバーを止めた時 (threadIntervalEvent = false) と、
 * 止めてすぐ起動し直した時 (serverId が新しくなる) は、古いループを止める
 */
const isResIntervalActive = (exeId: number) => threadIntervalEvent && exeId === serverId;

const getResInterval = async (exeId: number) => {
  // 待っている間にサーバーを止めていたら、次の取得はしない
  if (!isResIntervalActive(exeId)) return;

  let resNum: number;
  let isfirst = false;

  // 板URLが未指定ならスキップ
  if (!globalThis.config.url) {
    await sleep(globalThis.config.interval * 1000);
    getResInterval(exeId);
    return;
  }

  if (!globalThis.electron.threadNumber) {
    // 初回
    isfirst = true;
    resNum = NaN;
    // 板のデフォルトネームを取得しておく (匿名判定用)。初回とスレ移動後に走る
    void refreshBbsDefaultName(globalThis.config.url);
  } else {
    // 2回目以降
    resNum = globalThis.electron.threadNumber;
  }

  let result = await getBbsResponse(globalThis.config.url, resNum);
  // 取得している間にサーバーを止めていたら、結果は使わない (表示・レス番号の更新・自動スレ立てや移動をしない)
  if (!isResIntervalActive(exeId)) return;
  if (isfirst && result.length > 0) {
    const threadTitle = result[0].threadTitle as string;
    globalThis.electron.mainWindow.webContents.send(electronEvent.UPDATE_STATUS, { commentType: 'bbs', category: 'title', message: threadTitle });
    // 自動スレ立てが同名スレを作ることになる場合、この時点で知らせる (チャット窓のみ)
    warnAutoCreateThreadTitle(threadTitle);
  }

  // 指定したレス番以下は除外対象
  if (resNum) {
    result = result.filter((res) => (res.number ? Number(res.number) > resNum : true));
  }

  if (result.length > 0 && result[result.length - 1].number) {
    globalThis.electron.threadNumber = Number(result[result.length - 1].number);

    if (isfirst) {
      // 初回取得の時はチャットウィンドウにだけ表示
      let temp = result;
      if (!globalThis.config.dispSort) {
        temp = temp.reverse();
      }
      sendDomForChatWindow(temp);
    } else {
      for (const item of result) {
        // リストに同じレス番があったら追加しない
        if (!globalThis.electron.commentQueueList.find((comment) => comment.number === item.number)) {
          globalThis.electron.commentQueueList.push(item);
        }
      }
    }
  }
  // status の UPDATE_STATUS は getRes 内部で success/error 双方の経路で発火するのでここでは不要

  await checkAutoCreateThread();

  await checkAutoMoveThread();

  await notifyThreadResLimit();

  if (isResIntervalActive(exeId)) {
    await sleep(globalThis.config.interval * 1000);
    getResInterval(exeId);
  }
};

/** レス番が上限かチェックして、超えてたら通知する */
const notifyThreadResLimit = async () => {
  if (globalThis.config.notifyThreadResLimit > 0 && globalThis.electron.threadNumber >= globalThis.config.notifyThreadResLimit) {
    sendDomForChatWindow([
      {
        name: 'unacastより',
        imgUrl: '/img/unacast.png',
        text: `レスが${globalThis.config.notifyThreadResLimit}を超えました。次スレを立ててください。`,
        type: 'comment',
        from: 'system',
      },
    ]);
    // スレ立て中だと思うのでちょっと待つ
    await sleep(10 * 1000);
  }
};

/**
 * 自動スレ立てのプレビュー。
 * 現在の掲示板URLを元に、自動スレ立てが実行された場合に「どんなタイトル・本文で
 * 立つのか」のサンプルを返す (書き込みは行わない)。ユーザーが有効化を判断する材料。
 */
ipcMain.handle(electronEvent.AUTO_CREATE_THREAD_PREVIEW, async (_event, threadUrl: string) => {
  try {
    if (!threadUrl) return { ok: false, error: '掲示板URLが設定されていません。' };
    const source = await getThreadFirstPost(threadUrl);
    if (!source || !source.title) return { ok: false, error: 'スレッドの内容を取得できませんでした。URLを確認してください。' };
    return {
      ok: true,
      currentTitle: source.title,
      title: incrementThreadTitle(source.title),
      name: source.name,
      mail: source.mail,
      body: source.body,
    };
  } catch (e) {
    log.error(e);
    return { ok: false, error: 'プレビューの取得中にエラーが発生しました。' };
  }
});

/**
 * 自動スレ立て済みのスレURL。1スレにつき1回しか実行しないためのガード。
 * 失敗しても再試行しない (書き込み系のリトライ嵐を避ける)。
 */
let autoCreatedForThreadUrl = '';

/**
 * 自動スレ立て。
 * レス数が設定の閾値 (既定950) に達したら、現スレのタイトルの数字を
 * インクリメントし、1レス目の内容をコピーして次スレを作成する。
 * 作成のみ行い、移動は既存の自動スレ移動 (1000到達で次スレを発見して移動) に任せる。
 */
const checkAutoCreateThread = async () => {
  const cfg = globalThis.config.autoCreateThread;
  if (!cfg?.enable) return;
  const threshold = cfg.resThreshold > 0 ? cfg.resThreshold : 950;
  if (!globalThis.electron.threadNumber || globalThis.electron.threadNumber < threshold) return;

  const threadUrl = globalThis.config.url;
  if (!threadUrl || autoCreatedForThreadUrl === threadUrl) return;
  // 二重実行防止のため先にマークする (失敗しても同一スレでは再試行しない)
  autoCreatedForThreadUrl = threadUrl;

  try {
    // 現スレの1レス目からコピー元を取得し、タイトルの数字をインクリメント
    const source = await getThreadFirstPost(threadUrl);
    if (!source || !source.title) {
      log.error(`[autoCreateThread] コピー元スレの取得に失敗 ${threadUrl}`);
      return;
    }
    const newTitle = incrementThreadTitle(source.title);

    // 板一覧に同名スレが既にあれば作らない (他者が先に立てたケース)
    const boardInfo = await threadUrlToBoardInfo(threadUrl);
    if (boardInfo.status !== 'ok') {
      log.error(`[autoCreateThread] 板情報の取得に失敗 ${threadUrl}`);
      return;
    }
    const normalize = (s: string) => s.replace(/\s+/g, '');
    const threadList = await getThreadList(boardInfo.boardUrl);
    if (threadList.some((t) => normalize(t.name) === normalize(newTitle))) {
      log.info(`[autoCreateThread] 同名スレが既に存在するためスキップ: ${newTitle}`);
      return;
    }

    log.info(`[autoCreateThread] レス${globalThis.electron.threadNumber}到達。次スレ「${newTitle}」を作成します`);
    const result = await createThreadOnBoard(boardInfo.boardUrl, { title: newTitle, name: source.name, mail: source.mail, body: source.body });
    // 結果通知はチャットウィンドウのみ (配信画面・SE・読み上げには流さない)
    sendDomForChatWindow([
      {
        name: 'unacastより',
        imgUrl: '/img/unacast.png',
        text: result.ok ? `次スレ 「${newTitle}」 を自動作成しました` : `次スレの自動作成に失敗しました (${result.error ?? '原因不明'})`,
        type: 'comment',
        from: 'system',
      },
    ]);
  } catch (e) {
    log.error('[autoCreateThread] 失敗');
    log.error(e);
  }
};

/**
 * 自動スレ立ての早期警告。
 * タイトルに数字が無い場合、インクリメント後も同名のため同名スレ存在チェック
 * (現スレ自身がヒットする) で必ずスキップされ、自動スレ立ては動作しない。
 * それをスレの初回読み込み時点でチャットウィンドウにだけ知らせる
 * (閾値到達まで気付けないのを防ぐ。配信画面には流さない)。
 */
const warnAutoCreateThreadTitle = (threadTitle: string | undefined) => {
  if (!globalThis.config.autoCreateThread?.enable) return;
  if (!threadTitle) return;
  if (incrementThreadTitle(threadTitle) !== threadTitle) return;
  sendDomForChatWindow([
    {
      name: 'unacastより',
      imgUrl: '/img/unacast.png',
      text: '自動スレ立て: 現在のスレッドタイトルに数字が無いため、自動スレ立ては動作しません。使用する場合はタイトルに数字を入れてください',
      type: 'comment',
      from: 'system',
    },
  ]);
};

/** 自動スレ移動で1回の探索につき実レス数を検証する候補数の上限 (負荷対策) */
const AUTO_MOVE_VERIFY_LIMIT = 5;

const checkAutoMoveThread = async () => {
  if (!globalThis.config.moveThread) return;
  if (globalThis.electron.threadNumber < 1000) return;

  const threadUrl = globalThis.config.url;

  // スレ一覧を取得
  const boardInfo = await threadUrlToBoardInfo(threadUrl);
  const threadList = await getThreadList(boardInfo.boardUrl);
  const candidates = threadList.filter((item) => item.url !== threadUrl && item.resNum < 1000);

  // subject.txt のレス数は実態とずれることがある (999 表示だが実際は 1000 到達済み等)。
  // 候補スレを実際に読んでレス数を検証し、本当に 1000 未到達のスレへだけ移動する。
  // 到達済み・取得失敗の候補は除外して次の候補を試す。
  let target: (typeof candidates)[number] | undefined;
  for (const candidate of candidates.slice(0, AUTO_MOVE_VERIFY_LIMIT)) {
    const actualResCount = await getThreadResCount(candidate.url);
    if (actualResCount !== null && actualResCount < 1000) {
      target = candidate;
      break;
    }
    log.info(`[autoMoveThread] 候補「${candidate.name}」を除外 (一覧上=${candidate.resNum} 実レス数=${actualResCount ?? '取得失敗'})`);
  }
  if (!target) return;

  // 次スレが見つかったので移動する
  globalThis.electron.commentQueueList.push({
    name: 'unacastより',
    imgUrl: '/img/unacast.png',
    text: `レス1000を超えました。次スレ候補 「${target.name}」 に移動します`,
    type: 'comment',
    from: 'system',
  });

  globalThis.config.url = target.url;
  globalThis.electron.threadNumber = 0;

  globalThis.electron.mainWindow.webContents.send(electronEvent.SAVE_CONFIG, globalThis.config);
};

/**
 * キューに溜まったコメントをブラウザに表示する
 */
const taskScheduler = async (exeId: number) => {
  // 待っている間にサーバーを止めていたら、何もしない
  if (!(isExecuteQue && exeId === serverId)) return;
  if (globalThis.electron?.commentQueueList?.length > 0) {
    log.info(`[taskScheduler] ${globalThis.electron?.commentQueueList?.length}`);
    if (globalThis.config.commentProcessType === 0) {
      // 一括
      let temp = [...globalThis.electron.commentQueueList];
      globalThis.electron.commentQueueList = [];
      // 新着が上の場合は逆順にする
      if (!globalThis.config.dispSort) {
        temp = temp.reverse();
      }
      sendDom(temp);

      if (globalThis.config.translate.enable) {
        globalThis.electron.translateQueueList.push(...temp);
      }
    } else {
      // 1個ずつ
      const comment = globalThis.electron.commentQueueList.shift() as UserComment;
      await sendDom([comment]);

      if (globalThis.config.translate.enable) {
        globalThis.electron.translateQueueList.push(comment);
      }
    }
  }

  if (isExecuteQue && exeId === serverId) {
    await sleep(nextSchedulerDelayMs());
    taskScheduler(exeId);
  }
};

/**
 * taskScheduler の次回起動までの待ち時間 (ms) を決定する。
 *
 * 通常は 100ms で、配信サイトの自然なペース (秒間 1-2 件程度) を想定した間隔。
 * ただし以下の「待たせる理由が一つも無い」状況に限り、キュー消化を優先するため短縮する:
 *   - dispType が 0 (チャット風)   ... SpeechCast 風の minDisplayTime 拘束が無い
 *   - SE 全 OFF (playSe / playSeStt)
 *   - 読み上げ全 OFF (typeYomiko / typeYomikoStt がいずれも 'none')
 *   - キュー長 > BURST_THRESHOLD ... 単発・小さいバーストは通常通り表示
 */
const TASK_NORMAL_DELAY_MS = 100;
const TASK_FAST_DELAY_MS = 10;
const BURST_THRESHOLD = 10;
const nextSchedulerDelayMs = (): number => {
  const queueLen = globalThis.electron?.commentQueueList?.length ?? 0;
  if (queueLen <= BURST_THRESHOLD) return TASK_NORMAL_DELAY_MS;
  const cfg = globalThis.config;
  if (!cfg) return TASK_NORMAL_DELAY_MS;
  const noAudio = !cfg.playSe && !cfg.playSeStt && cfg.typeYomiko === 'none' && cfg.typeYomikoStt === 'none';
  const isChatStyle = cfg.dispType === 0;
  return isChatStyle && noAudio ? TASK_FAST_DELAY_MS : TASK_NORMAL_DELAY_MS;
};

/**
 * キューに溜まったコメントをブラウザに表示する
 */
const translateTaskScheduler = async (exeId: number) => {
  // 待っている間にサーバーを止めていたら、何もしない
  if (!(isExecuteQue && exeId === serverId)) return;
  if (globalThis.electron?.translateQueueList?.length > 0) {
    log.info(`[translateTaskScheduler] ${globalThis.electron?.translateQueueList?.length}`);
    // 1個ずつ
    const comment = globalThis.electron.translateQueueList.shift() as UserComment;
    if (globalThis.config.translate.targetLang === 'ja' && !isNihongo(comment.text)) {
      // 日本語が1文字も入ってなければ翻訳する
      await sendDomForTranslateWindow(comment);
    } else if (globalThis.config.translate.targetLang === 'en') {
      // 英語オンリーってどうやって簡易的に判断するのかよくわからないので全部翻訳する
      await sendDomForTranslateWindow(comment);
    }
  }

  if (isExecuteQue && exeId === serverId) {
    await sleep(500);
    translateTaskScheduler(exeId);
  }
};

/** 読み子によって発話中であるか */
let isSpeaking = false;
/**
 * 発話の世代。playYomiko が呼ばれるたびに増える。
 * 分割読み上げのチャンクループは自分の世代と一致しなくなった時点で自発的に停止する
 * (commentProcessType=0 で並走する後続の発話が来た場合の中断用)。
 */
let speechGeneration = 0;

/**
 * VOICEVOX の分割読み上げ。
 * テキストを文単位のチャンクに分割し、先頭チャンクの再生中に次のチャンクを合成することで
 * 第一声までの時間を短くする。1チャンクに収まる短文は従来と同じ一括合成・再生になる。
 *
 * 注意: DLL 接続 (FFI) の場合は合成が main プロセスをブロックする (従来の全文一括合成と同じ制約。
 * 再生自体は renderer の audio 要素なので途切れない)。エンジン HTTP API 接続の場合は非同期。
 * 将来課題: FFI 合成の worker_threads 化。
 */
const speakVoicevoxChunked = (msg: string, gen: number) =>
  speakChunked(
    'voicevox',
    msg,
    gen,
    // プレフィックスは先頭チャンクのみ
    async (chunk, isFirst) => {
      const buf = await voiceVox.synthesize(chunk, isFirst);
      if (buf) {
        clearYomikoError('voicevox');
      } else if (!(await refreshVoiceVoxConnection())) {
        // 一度つながった後に VOICEVOX アプリが終了した場合など (状態も「つながっていない」になる)
        notifyYomikoError('voicevox', VOICEVOX_NOT_CONNECTED_MESSAGE);
      } else {
        notifyYomikoError('voicevox', 'VOICE VOXで読み上げられませんでした。詳しくはログを確かめてください。');
      }
      return buf;
    },
    (buf) => voiceVox.playWav(buf),
  );

/**
 * 読み上げに失敗した時に、チャットウィンドウへ知らせる。
 * 同じ読み子で同じ失敗が続く間は 1 回だけ知らせ、読み上げに成功したら (clearYomikoError) また知らせるようにする
 */
const notifiedYomikoErrors = new Map<string, string>();
/** VOICEVOX につながらない時の知らせ (一度もつながっていない時と、つながった後に落ちた時で共通) */
const VOICEVOX_NOT_CONNECTED_MESSAGE = 'VOICE VOXにつながっていないため、読み上げられませんでした。VOICE VOXが起動しているか、設定を確かめてください。';
const notifyYomikoError = (yomiko: string, message: string) => {
  if (notifiedYomikoErrors.get(yomiko) === message) return;
  notifiedYomikoErrors.set(yomiko, message);
  log.warn(`[playYomiko] 読み上げに失敗 (${yomiko}): ${message}`);
  sendDomForChatWindow([{ name: 'unacastより', imgUrl: '/img/unacast.png', text: escapeHtml(message), type: 'comment', from: 'system' }]);
};
const clearYomikoError = (yomiko: string) => notifiedYomikoErrors.delete(yomiko);

/**
 * OpenAI 互換 TTS の読み上げ。全文を 1 回で合成する (分割しない)。
 * Irodori-TTS などは合成時間が文の長さにほとんどよらず (GPU で 1 回 2〜3 秒)、分けても第一声が早くならないため。
 * 長文の分割はサーバー側 (Irodori-TTS-Server の chunking) に任せる。
 */
const speakOpenAiTts = (msg: string, gen: number) =>
  speakChunked(
    'openaiTts',
    msg,
    gen,
    async (chunk) => {
      const result = await openAiTts.request(globalThis.config.openaiTts, chunk);
      if (result.ok) {
        clearYomikoError('openaiTts');
        return result.audio;
      }
      // 中断 (読み上げ中断ボタンや次の発話) は失敗として知らせない
      if (!result.canceled) notifyYomikoError('openaiTts', `OpenAI互換TTSで読み上げられませんでした。${result.message}`);
      return null;
    },
    (buf) =>
      globalThis.electron.mainWindow.webContents.send(electronEvent.SPEAK_WAV, { wavblob: buf, volume: audioVolumeOf(globalThis.config.bouyomiVolume), deviceId: undefined }),
    false,
  );

/**
 * 分割読み上げの共通部分。先頭チャンクの再生中に次のチャンクを合成する。
 * 再生は renderer の audio 要素で行い、再生完了 (SPEAKING_END) で isSpeaking が false になる。
 * split が false なら分割せず、全文を 1 チャンクとして合成・再生する。
 */
const speakChunked = async (
  label: string,
  msg: string,
  gen: number,
  synthesize: (chunk: string, isFirst: boolean) => Promise<Uint8Array | null>,
  play: (buf: Uint8Array) => void,
  split = true,
) => {
  const chunks = split ? splitYomikoText(msg) : msg ? [msg] : [];
  if (chunks.length === 0) {
    isSpeaking = false;
    return;
  }
  if (chunks.length > 1) log.info(`[playYomiko] ${label} 分割読み上げ (${chunks.length}チャンク)`);
  let next = await synthesize(chunks[0], true);
  for (let i = 0; i < chunks.length; i++) {
    if (gen !== speechGeneration) return; // 新しい発話に中断された (isSpeaking は新しい発話の所有物なので触らない)
    const buf = next;
    next = null;
    if (buf) {
      isSpeaking = true;
      play(buf);
    }
    // 再生中に次のチャンクを合成しておく
    if (i + 1 < chunks.length) {
      next = await synthesize(chunks[i + 1], false);
    }
    if (buf) {
      // このチャンクの再生完了 (SPEAKING_END) または中断を待つ。
      // 合成に失敗したチャンクは再生していないので待たずに次へ (待つと SPEAKING_END が来ずハングする)
      while (isSpeaking && gen === speechGeneration) {
        await sleep(50);
      }
      if (gen !== speechGeneration) return;
    }
  }
  isSpeaking = false;
};

/** 読み子を再生する */
const playYomiko = async (typeYomiko: typeof config.typeYomiko, msg: string) => {
  // log.info('[playYomiko] start');
  const gen = ++speechGeneration;
  currentYomikoType = typeYomiko;
  if (isSpeaking) {
    // 以前の読み子がまだ読んでいる
    switch (typeYomiko) {
      case 'tamiyasu': {
        // TODO:強制的に発話を終了する
        break;
      }
      case 'bouyomi': {
        // TODO:強制的に発話を終了する
        break;
      }
      case 'voicevox': {
        // 強制的に発話を終了する
        if (voiceVox) voiceVox.abort();
        break;
      }
      case 'openaiTts': {
        // 再生中の音声を止め、合成中のリクエストを打ち切る
        openAiTts.abort();
        globalThis.electron.mainWindow.webContents.send(electronEvent.ABORT_WAV);
        break;
      }
    }
  }
  isSpeaking = true;

  // 読み子呼び出し
  switch (typeYomiko) {
    case 'tamiyasu': {
      runTamiyasu(msg);
      // 読み子が読んでる時間分相当待つ
      globalThis.electron.mainWindow.webContents.send(electronEvent.WAIT_YOMIKO_TIME, msg);
      break;
    }
    case 'bouyomi': {
      const bouyomiClient = getBouyomi();
      if (bouyomiClient) {
        bouyomiClient.speak(msg);
        // 読み子が読んでる時間分相当待つ
        globalThis.electron.mainWindow.webContents.send(electronEvent.WAIT_YOMIKO_TIME, msg);
      } else {
        isSpeaking = false;
      }
      break;
    }
    case 'voicevox': {
      // つながっていなければ、つなぎ直しを試す (VOICEVOX アプリを後から起動した・起動し直した場合に読めるように)
      if (!voiceVox?.available && !(await refreshVoiceVoxConnection())) {
        notifyYomikoError('voicevox', VOICEVOX_NOT_CONNECTED_MESSAGE);
        isSpeaking = false;
        break;
      }
      // 分割読み上げ (全チャンクの再生完了まで待つので、末尾の while は使わない)
      await speakVoicevoxChunked(msg, gen);
      return;
    }
    case 'openaiTts': {
      await speakOpenAiTts(msg, gen);
      return;
    }
    default:
      isSpeaking = false;
      break;
  }
  // 読み子がまだ読んでたら待つ
  while (isSpeaking) {
    await sleep(50);
  }
  // log.info('[playYomiko] end');
};
ipcMain.on(electronEvent.SPEAKING_END, () => (isSpeaking = false));

/** OpenAI 互換 TTS の声の一覧 (設定画面と MCP から) */
export const listOpenAiTtsVoices = (cfg: (typeof globalThis)['config']['openaiTts']) => openAiTts.listVoices(cfg);

ipcMain.handle(electronEvent.LIST_OPENAI_TTS_VOICES, (_event, cfg: (typeof globalThis)['config']['openaiTts']) => listOpenAiTtsVoices(cfg));

/**
 * 民安★Talk に文章を渡す (vrx.exe "文章")。民安★Talk は常駐アプリで、起動したプロセスは渡したらすぐ終わる。
 * パスの誤りなどで起動できなかった時は、未処理の例外にせずログに残す。
 */
const runTamiyasu = (text: string) => {
  log.debug(`${config.tamiyasuPath} "${text}"`);
  if (!config.tamiyasuPath) return;
  const child = spawn(config.tamiyasuPath, [text]);
  child.on('error', (e) => log.error(`民安★Talk を起動できません: ${e.message}`));
};

/**
 * 民安★Talk の読み上げを中断する時に送る短い文章。
 * 民安★Talk には外から読み上げを止める手段が無いため、基本設定の「ただちに再生」(新しい文章が来たら
 * 今の再生を止めて読む) が有効な場合に、新しい文章で今の読み上げを打ち切らせる割り込みとして使う。
 */
const TAMIYASU_INTERRUPT_TEXT = '。';

/** 今の発話で使っている読み子 (中断時の止め方を選ぶのに使う) */
let currentYomikoType: typeof config.typeYomiko = 'none';

/**
 * 読み上げ中断ボタン (#77) で呼ばれる。読み子の発話を止め、playYomiko の待ちを打ち切る。
 * - VOICEVOX: 再生を止め、世代を進めて残りの分割チャンクを捨てる
 * - OpenAI 互換 TTS: VOICEVOX と同じく再生を止め、合成中のリクエストも打ち切る
 * - 棒読みちゃん: 今読んでいる 1 件をスキップさせる
 * - 民安★Talk: 短い文章を送って割り込む (民安★Talk の「ただちに再生」が有効な場合に今の読み上げが止まる)
 */
setSpeechStopHandler(() => {
  speechGeneration++;
  switch (currentYomikoType) {
    case 'voicevox':
      voiceVox?.abort();
      break;
    case 'openaiTts':
      openAiTts.abort();
      globalThis.electron.mainWindow.webContents.send(electronEvent.ABORT_WAV);
      break;
    case 'bouyomi':
      getBouyomi()?.skip();
      break;
    case 'tamiyasu':
      runTamiyasu(TAMIYASU_INTERRUPT_TEXT);
      break;
  }
  // 棒読みちゃん・民安★Talk の「読んでいる時間相当の待ち」を renderer 側で打ち切る
  globalThis.electron.mainWindow.webContents.send(electronEvent.CANCEL_WAIT_YOMIKO_TIME);
  isSpeaking = false;
});

let isPlayingSe = false;
const playSe = async () => {
  // log.info('[playSe] start');
  const wavfilepath = globalThis.electron.seList[Math.floor(Math.random() * globalThis.electron.seList.length)];
  isPlayingSe = true;
  for (const deviceId of globalThis.config.audioOutputDevices) {
    globalThis.electron.mainWindow.webContents.send(electronEvent.PLAY_SOUND_START, { wavfilepath, volume: globalThis.config.playSeVolume, deviceId: deviceId });
  }

  while (isPlayingSe) {
    await sleep(50);
  }
  // log.info('[playSe] end');
};
ipcMain.on(electronEvent.PLAY_SOUND_END, () => (isPlayingSe = false));

export const createDom = (message: UserComment, type: 'chat' | 'server', isAA?: boolean) => {
  let domStr = `<li class="list-item">`;

  /** レス番とかの行が何かしら表示対象になっているか */
  let isResNameShowed = false;

  // アイコン表示
  if (globalThis.config.showIcon) {
    domStr += `
    <span class="icon-block">
      <img class="icon" src="${convertUrltoImgTagSrc(message.imgUrl)}">
    </span>
    `;
    isResNameShowed = true;
  }

  domStr += `<div class="content">`;

  // NG マーク (チャットウィンドウ・通常NGのみ表示。
  // 配信側と透明NGには元々 isNg が立ったメッセージが届かないルートなので、
  // ここに来る chat の isNg は通常NGに限られる)
  if (type === 'chat' && message.isNg) {
    domStr += `<span class="ng-mark" title="NGワード">🚫</span>`;
    isResNameShowed = true;
  }

  // レス番表示
  if (globalThis.config.showNumber && message.number) {
    domStr += `
      <span class="resNumber">${message.number}</span>
    `;
    isResNameShowed = true;
  }
  // 名前表示
  if (globalThis.config.showName && message.name) {
    domStr += `<span class="name">${message.name}</span>`;
    isResNameShowed = true;
  }
  // 時刻表示
  if (globalThis.config.showTime && message.date) {
    domStr += `<span class="date">${message.date}</span>`;
    isResNameShowed = true;
  }

  // 名前と本文を改行で分ける
  // 名前や時刻の行が一つも無ければ、改行しない
  if (globalThis.config.newLine && isResNameShowed) {
    domStr += '<br />';
  } else if (globalThis.config.aamode.enable && isAA) {
    // AAモードがオンで対象がAAなら強制的に改行する
    domStr += '<br />';
  }

  // リンクを整形する
  const text = message.text
    .replace(/<a .*?>/g, '') // したらばはアンカーをaタグ化している
    .replace(/<\\a>/g, '');

  // httpの直前に英数字記号が無い箇所を置換
  const reg = new RegExp("(h?ttps?(://[-_.!~*'()a-zA-Z0-9;/?:@&=+$,%#]+))", 'g');
  // FIXME: imgタグへの誤爆を雑に回避
  const tempText = text.replace(/"http/g, '★★★★http★★★★');
  let commentText = tempText.replace(reg, '<span class="url" onClick=\'urlopen("$1")\'>$1</span>');
  commentText = commentText.replace(/★★★★http★★★★/g, '"http');
  if (isAA) {
    domStr += `
    <span class="aares">
      ${commentText}
    </span>
  `;
  } else {
    domStr += `
    <span class="res">
      ${commentText}
    </span>
  `;
  }

  // サムネイル表示
  const isThumbnailShow = (globalThis.config.thumbnail == 1 && type === 'chat') || globalThis.config.thumbnail == 2;
  if (isThumbnailShow) {
    const imgreg = new RegExp("(h?ttps?(://[-_.!~*'()a-zA-Z0-9;/?:@&=+$,%#]+)(.jpeg|.jpg|.png|.gif|.webp))", 'g');
    const imgUrls: string[] = [];
    const matched = text.match(imgreg);
    if (matched) {
      matched.map((value) => {
        // log.info(value);
        imgUrls.push(value);
      });
    }
    if (imgUrls.length > 0) {
      domStr += '<div class="thumbnail">';
      domStr += imgUrls
        .map((url) => {
          let tmp = url;
          if (tmp.match(/^ttp/)) {
            tmp = `h${tmp}`;
          }
          return `<img class="img" src="${tmp}" onClick='imageopen("${tmp}")' />`;
        })
        .join('');

      domStr += '</div>';

      // 画像URL非表示が有効なら消す
      if (globalThis.config.hideImgUrl) {
        for (const imgurl of imgUrls) {
          // log.info('非表示するぞ ' + imgurl);
          domStr = domStr.replace(`<span class="url" onClick='urlopen("${imgurl}")'>${imgurl}</span>`, '');
        }
      }
    }
  }

  // 〆
  domStr += `</div>
  </li>`;

  return domStr;
};

/**
 * コメントのDOMをブラウザに送る
 * 必要ならレス着信音も鳴らす
 * @param message
 */
export const sendDom = async (messageList: UserComment[]) => {
  try {
    // AA判定 → NG判定 (この2つは純関数。isAA / isNg / ngDisplayType を message に付与する)
    const newList = judgeNgWord(judgeAaMessage(messageList));

    // 配信画面 (WebSocket でブラウザソースへ送る分) は sourceFilter.broadcast でフィルタし、
    // さらに NG コメントは常に非表示。
    const broadcastList = filterByAxis('broadcast', newList).filter((m) => !m.isNg);
    if (broadcastList.length > 0 && displayClients.size > 0) {
      const domStr = broadcastList.map((message) => createDom(message, 'server', message.isAA)).join('\n');
      const socketObject: CommentSocketMessage = {
        type: 'add',
        message: domStr,
      };
      displayClients.forEach((client) => {
        client.send(JSON.stringify(socketObject));
      });
    }

    // レンダラーのコメント一覧にも表示 (透明NGの除外は sendDomForChatWindow 内で行う)
    sendDomForChatWindow(newList);

    // 読み上げ・SE は NG でない最後のコメントを対象にする (全件 NG なら無音)
    const nonNgList = newList.filter((m) => !m.isNg);
    const seTarget = nonNgList[nonNgList.length - 1];
    // 読み上げだけは「読み上げをスキップするレス番号」に該当するレスを候補から外す。
    // (同じ回に他のレスも来ていればそちらを読む。表示・SE には影響させない)
    const skipResNumbers = parseResNumberList(globalThis.config.yomikoSkipResNumbers ?? '').numbers;
    const speakCandidates = nonNgList.filter((m) => !isYomikoSkippedResNumber(m, skipResNumbers));
    const speakTarget = speakCandidates[speakCandidates.length - 1];

    // レス着信音
    if (seTarget && globalThis.electron.seList.length > 0) {
      if (nonNgList.every((message) => message.from === 'stt')) {
        // メッセージが全て音声認識の場合は専用の設定を見る
        if (config.playSeStt) {
          await playSe();
        }
      } else {
        if (config.playSe) {
          await playSe();
        }
      }
    }

    // 読み上げと、表示を維持する待ちは中断できる (#77)。その間を読み上げ中のセッションとする
    // メッセージが音声認識かどうかで使う読み子を分ける
    const typeYomiko = speakTarget ? (speakTarget.from === 'stt' ? globalThis.config.typeYomikoStt : globalThis.config.typeYomiko) : 'none';
    const holdDisplay = globalThis.config.dispType === 1;
    const speechSession = typeYomiko !== 'none' || holdDisplay ? beginSpeechSession() : null;
    try {
      // 読み子
      if (speakTarget && typeYomiko !== 'none') {
        // 読み上げテンプレートを解決 (ソース別 × 匿名/非匿名。{text} {name} {res} が使える)
        const template = resolveYomikoTemplate(globalThis.config.yomikoTemplate, speakTarget.from, speakTarget.isAnonymous);

        let text: string;
        if (speakTarget.isAA && config.aamode.enable) {
          // 対象のレスがAAで、AAモードが有効なら、{text} はアスキーアート (speakWord) にする
          text = applyYomikoTemplate(template, speakTarget, config.aamode.speakWord);
          text = removeEmoji(decodeNumericCharRefs(text));
          text = unescapeHtml(text);
        } else {
          // タグを除去する
          let t = speakTarget.text;
          t = t.replace(/<br\s*\/?>\s*/g, '\n ');
          t = t.replace(/<img.*?\/>/g, '');
          t = t.replace(/<a .*?>/g, '').replace(/<\/a>/g, '');
          // テンプレート展開 (整形後・辞書前: 読み上げ辞書が {name} 部分にも効くように)
          t = applyYomikoTemplate(template, speakTarget, t);
          // 読み上げ辞書の置き換え
          config.yomikoDictionary.forEach((entry) => {
            t = t.replace(new RegExp(entry.pattern, 'gim'), entry.pronunciation);
          });
          // 数値文字参照 (&#10084; 等) を復号したうえで、Unicode 絵文字は読み上げに渡さない
          t = removeEmoji(decodeNumericCharRefs(t));
          t = unescapeHtml(t);

          if (globalThis.config.yomikoReplaceNewline) {
            t = t.replace(/\r\n/g, ' ').replace(/\n/g, ' ');
          }
          text = t;
        }
        // 読み上げ省略ライン (全読み子共通。最終整形後のテキストの文字数で判定する)
        text = applyYomikoOmit(text, globalThis.config.yomikoOmit);
        // テンプレート展開の結果が空 (本文が絵文字のみ等) なら読み上げない
        if (text.trim()) {
          await playYomiko(typeYomiko, text);
        }
      }

      // 追加で表示を維持する時間 (中断されたら待たない)
      if (holdDisplay && speechSession) {
        await sleepUnlessStopped(globalThis.config.minDisplayTime * 1000, speechSession.signal);
      }
    } finally {
      speechSession?.end();
    }

    // 鳴らし終わって読み子が終わった
    resetInitMessage();
  } catch (e) {
    log.error(e);
  }
};

/**
 * チャットウィンドウへのコメント表示。
 *
 * 呼び出し元 (sendDom) で既に isAA / isNg / ngDisplayType が付いている前提なので
 * judgeAaMessage を再実行しない (再実行すると判定済みフラグが上書きされてしまう)。
 * 透明NG (ngDisplayType==='transparent') のコメントは痕跡を残さないためここで除外する。
 * 通常NG は createDom 側で NG マーク付き表示する。
 */
const sendDomForChatWindow = (messageList: UserComment[]) => {
  const visible = messageList.filter((m) => !(m.isNg && m.ngDisplayType === 'transparent'));
  const domStr2 = visible
    .map((message) => {
      let imgUrl = message.imgUrl;
      // expressでホストしてそうなファイルパスならlocalhostを付与する
      if (message.imgUrl.match(/^\//)) {
        imgUrl = `http://localhost:${globalThis.config.port}${message.imgUrl}`;
      }
      // ローカルのファイルパスならpublicに補正する
      if (message.imgUrl.match(/^\./)) {
        imgUrl = `'../../public/${message.imgUrl}`;
      }
      return {
        ...message,
        imgUrl,
      };
    })
    .map((message) => createDom(message, 'chat', message.isAA))
    .join('\n');
  globalThis.electron.chatWindow.webContents.send(electronEvent.SHOW_COMMENT, { config: globalThis.config, dom: domStr2 });
  // Stream Deck などにも、チャットウィンドウと同じコメントを送る。
  // 「最新が上」の設定では、まとめて届いた分 (掲示板の初回読み込みなど) が新しい順に並べ替えて渡されてくるので、
  // 古い順に戻してから送る (送る側の履歴は常に古い順。新しい順のまま足すと並びが混ざり、件数の上限で古い方が残る)
  pushRemoteComments(globalThis.config.dispSort ? visible : [...visible].reverse());
};

const resetInitMessage = () => {
  if (globalThis.config.dispType === 1) {
    const resetObj: CommentSocketMessage = {
      type: 'reset',
      message: globalThis.config.initMessage,
    };
    displayClients.forEach((client) => {
      client.send(JSON.stringify(resetObj));
    });
  }
};

export const createTranslateDom = (message: UserComment, translated: string) => {
  let domStr = `<li class="list-item">`;

  /** レス番とかの行が何かしら表示対象になっているか */
  let isResNameShowed = false;

  // アイコン表示
  if (globalThis.config.showIcon) {
    domStr += `
    <span class="icon-block">
      <img class="icon" src="${convertUrltoImgTagSrc(message.imgUrl)}">
    </span>
    `;
  }

  domStr += `<div class="content">`;

  // レス番表示
  if (globalThis.config.showNumber && message.number) {
    domStr += `
      <span class="resNumber">${message.number}</span>
    `;
    isResNameShowed = true;
  }
  // 名前表示
  if (globalThis.config.showName && message.name) {
    domStr += `<span class="name">${message.name}</span>`;
    isResNameShowed = true;
  }
  // 時刻表示
  if (globalThis.config.showTime && message.date) {
    domStr += `<span class="date">${message.date}</span>`;
    isResNameShowed = true;
  }

  // 名前と本文を改行で分ける
  // 名前や時刻の行が一つも無ければ、改行しない
  if (isResNameShowed) {
    domStr += '<br />';
  }

  log.info(`${translated}   ---  ${message.text}`);

  domStr += `
  <div class="res">
    ${translated}
  </div>
  <hr style="margin: 1px;border-top: 1px solid black" />
  <span class="res-org">
    ${message.text}
  </span>
`;

  // 〆
  domStr += `</div>
  </li>`;

  return domStr;
};

/** 翻訳ウィンドウへのコメント表示 */
const sendDomForTranslateWindow = async (message: UserComment) => {
  log.info('[sendDomForTranslateWindow]');
  message.imgUrl = message.imgUrl && message.imgUrl.match(/^\./) ? '../../public/' + message.imgUrl : message.imgUrl;

  try {
    const reg = new RegExp("(h?ttps?(://[-_.!~*'()a-zA-Z0-9;/?:@&=+$,%#]+))", 'g');
    const orgText = message.text
      .replace(/<a .*?>/g, '')
      .replace(/<\\a>/g, '')
      .replace(/<img .*?>/g, '')
      .replace(/<\\img>/g, '')
      .replace(reg, '')
      .trim();

    const translated = await tr(unescapeHtml(orgText), {
      to: globalThis.config.translate.targetLang,
      from: 'auto',
      tld: globalThis.config.translate.targetLang === 'ja' ? 'co.jp' : 'com',
    });
    log.info(`[sendDomForTranslateWindow] ${translated.text}`);
    // もし何もテキストとして残らなかったら表示しない
    if (!translated.text) return '';

    const domStr = createTranslateDom({ ...message, text: orgText }, escapeHtml(translated.text));

    globalThis.electron.translateWindow.webContents.send(electronEvent.SHOW_COMMENT_TL, { config: globalThis.config, dom: domStr });
  } catch (e) {
    log.error(JSON.stringify(e));
    globalThis.electron.translateWindow.webContents.send(electronEvent.SHOW_COMMENT_TL, { config: globalThis.config, dom: '<div>翻訳でエラー</div>' });
  }
};

ipcMain.on(electronEvent.PREVIEW_IMAGE, (event, url: string) => {
  globalThis.electron.imagePreviewWindow.webContents.send(electronEvent.PREVIEW_IMAGE, url);
  globalThis.electron.imagePreviewWindow.show();
});

export default {};
