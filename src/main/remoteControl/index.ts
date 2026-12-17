/**
 * Stream Deck などの外部からの操作 (リモート操作) の受け口。
 *
 * PC の中 (127.0.0.1) だけで WebSocket を待ち受け、状態を送り、操作を受け付ける。やり取りの内容は protocol.ts。
 * 配信画面の HTTP サーバーとは別に、アプリの起動中ずっと待ち受ける (Stream Deck から「サーバー起動」できるように)。
 *
 * - 有効/無効と待ち受けポートは、ウィンドウ設定と同じく main 側 (electron-store) に保存する。既定は無効
 * - ブラウザで開いたページから接続されないよう、Origin ヘッダ付きの接続 (= ブラウザからの接続) は受け付けない
 * - 状態のうち、取得先の接続状態や設定値は設定画面 (renderer) が持っているので、renderer から送ってもらって合わせる
 * - サーバーの起動・停止と設定の変更は、設定画面のボタンと同じ処理を通すため renderer に任せる
 */
import { ipcMain } from 'electron';
import ElectronStore from 'electron-store';
import electronlog from 'electron-log';
import { WebSocketServer, WebSocket } from 'ws';
import { electronEvent } from '../const';
import { getChatWindowMode, setChatWindowMode } from '../chatWindowMode';
import { isSpeechActive, stopSpeech } from '../speechControl';
import { getDisplayClientCount } from '../startServer';
import { getRemoteCommentHistory, REMOTE_COMMENT_HISTORY_ON_CONNECT, subscribeRemoteComments } from './comments';
import { requestRenderer } from './rendererRequest';
import {
  REMOTE_PROTOCOL_VERSION,
  REMOTE_SOURCES,
  type RemoteCommand,
  type RemoteCommentsMessage,
  type RemoteResultMessage,
  type RemoteSource,
  type RemoteSourceState,
  type RemoteState,
  type RemoteStateMessage,
} from './protocol';
const log = electronlog.scope('remoteControl');

export const DEFAULT_REMOTE_CONTROL_PORT = 3940;

export type RemoteControlSettings = {
  /** 受け付けるか */
  enabled: boolean;
  /** 待ち受けポート */
  port: number;
};

export type RemoteControlStatus = RemoteControlSettings & {
  /** 待ち受け中か */
  listening: boolean;
  /** 待ち受けられなかった理由 (ポートが使用中など) */
  error?: string;
  /** 接続中のクライアント数 */
  clients: number;
};

/** renderer (設定画面) が持っている状態。変わるたびに renderer から送られてくる */
export type RendererRemoteState = {
  serverRunning: boolean;
  canStart: boolean;
  sources: Record<RemoteSource, RemoteSourceState>;
  speechVolume: number;
  se: RemoteState['se'];
  thread: { title: string; limit: number };
  /** 最新のコメントを上に出すか (適用済みの表示順の設定) */
  newestOnTop: boolean;
};

/** renderer に任せる操作 */
export type RendererRemoteCommand = Extract<RemoteCommand, { command: 'server.start' | 'server.stop' | 'config.set' | 'thread.openBrowser' | 'comment.test' }>;

/** 状態に変化が無いかを見る間隔 */
const STATE_CHECK_INTERVAL_MS = 300;

const idleSource: RemoteSourceState = { configured: false, level: 'idle', message: 'none', broadcast: true };

let settingsStore: ElectronStore<{ remoteControl: RemoteControlSettings }> | null = null;
let settings: RemoteControlSettings = { enabled: false, port: DEFAULT_REMOTE_CONTROL_PORT };
let server: WebSocketServer | null = null;
let listening = false;
let lastError: string | undefined;
let rendererState: RendererRemoteState | null = null;
let lastSentState = '';
let timer: NodeJS.Timeout | null = null;

export const buildRemoteState = (): RemoteState => {
  const r = rendererState;
  const sources = Object.fromEntries(REMOTE_SOURCES.map((s) => [s, r?.sources[s] ?? idleSource])) as Record<RemoteSource, RemoteSourceState>;
  return {
    server: { running: r?.serverRunning ?? false, canStart: r?.canStart ?? false, displayClients: getDisplayClientCount() },
    sources,
    speech: { active: isSpeechActive(), volume: r?.speechVolume ?? -1 },
    se: r?.se ?? { enabled: false, volume: 100 },
    chatWindow: getChatWindowMode(),
    thread: { title: r?.thread.title ?? '', resNumber: globalThis.electron?.threadNumber ?? 0, limit: r?.thread.limit ?? 1000 },
    // renderer から状態が届く前は、main が持っている設定で決める (dispSort が false なら最新が上)
    comments: { newestOnTop: r?.newestOnTop ?? !globalThis.config?.dispSort },
  };
};

const getStatus = (): RemoteControlStatus => ({ ...settings, listening, error: lastError, clients: server?.clients.size ?? 0 });

const notifyStatus = () => {
  const win = globalThis.electron?.mainWindow;
  if (win && !win.isDestroyed()) win.webContents.send(electronEvent.REMOTE_CONTROL_STATUS_UPDATED, getStatus());
};

const send = (ws: WebSocket, message: RemoteStateMessage | RemoteResultMessage | RemoteCommentsMessage) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
};

/** 状態が変わっていれば全クライアントに送る */
const broadcastIfChanged = (force = false) => {
  if (!server || server.clients.size === 0) return;
  const state = buildRemoteState();
  const json = JSON.stringify(state);
  if (!force && json === lastSentState) return;
  lastSentState = json;
  for (const ws of server.clients) send(ws, { type: 'state', version: REMOTE_PROTOCOL_VERSION, state });
};

const isRemoteSource = (v: unknown): v is RemoteSource => typeof v === 'string' && (REMOTE_SOURCES as readonly string[]).includes(v);
/** テストのコメントの名前・本文の長さの上限 */
const COMMENT_TEST_MAX_LENGTH = 2000;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));

/**
 * 受け取った操作を確かめて、扱える形に直す。不正なら理由を返す
 */
export const parseRemoteCommand = (raw: any): RemoteCommand | string => {
  switch (raw?.command) {
    case 'server.start':
    case 'server.stop':
    case 'speech.stop':
    case 'thread.openBrowser':
      return { command: raw.command };
    case 'comment.test': {
      if (raw.name !== undefined && typeof raw.name !== 'string') return 'name must be string';
      if (raw.text !== undefined && typeof raw.text !== 'string') return 'text must be string';
      if ((raw.name?.length ?? 0) > COMMENT_TEST_MAX_LENGTH || (raw.text?.length ?? 0) > COMMENT_TEST_MAX_LENGTH)
        return `name and text must be at most ${COMMENT_TEST_MAX_LENGTH} characters`;
      return { command: 'comment.test', ...(raw.name ? { name: raw.name } : {}), ...(raw.text ? { text: raw.text } : {}) };
    }
    case 'chatWindow.set': {
      const patch: Partial<RemoteState['chatWindow']> = {};
      for (const key of ['alwaysOnTop', 'frameless', 'clickThrough'] as const) {
        if (typeof raw.patch?.[key] === 'boolean') patch[key] = raw.patch[key];
      }
      if (Object.keys(patch).length === 0) return 'patch is empty';
      return { command: 'chatWindow.set', patch };
    }
    case 'config.patch':
      if (typeof raw.patch !== 'object' || raw.patch === null || Array.isArray(raw.patch)) return 'patch must be an object';
      return { command: 'config.patch', patch: raw.patch };
    case 'config.set':
      switch (raw.key) {
        case 'playSe':
          if (typeof raw.value !== 'boolean') return 'value must be boolean';
          return { command: 'config.set', key: 'playSe', value: raw.value };
        case 'playSeVolume':
          if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return 'value must be number';
          return { command: 'config.set', key: 'playSeVolume', value: clamp(raw.value, 0, 100) };
        case 'bouyomiVolume':
          if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return 'value must be number';
          return { command: 'config.set', key: 'bouyomiVolume', value: clamp(raw.value, -1, 100) };
        case 'sourceBroadcast':
          if (!isRemoteSource(raw.source)) return 'unknown source';
          if (typeof raw.value !== 'boolean') return 'value must be boolean';
          return { command: 'config.set', key: 'sourceBroadcast', source: raw.source, value: raw.value };
        default:
          return 'unknown config key';
      }
    default:
      return 'unknown command';
  }
};

/** 操作を実行する (Stream Deck・MCP サーバーから)。失敗したら例外を投げる */
export const executeRemoteCommand = async (command: RemoteCommand) => {
  switch (command.command) {
    case 'config.patch': {
      const result = await requestRenderer('config.patch', command.patch);
      if (!result.ok) throw new Error(result.errors.join('\n'));
      return;
    }
    case 'speech.stop':
      stopSpeech();
      return;
    case 'chatWindow.set':
      await setChatWindowMode(command.patch);
      return;
    default: {
      const win = globalThis.electron?.mainWindow;
      if (!win || win.isDestroyed()) throw new Error('main window is not ready');
      win.webContents.send(electronEvent.REMOTE_COMMAND, command as RendererRemoteCommand);
    }
  }
};

const handleMessage = async (ws: WebSocket, data: unknown) => {
  let raw: any;
  try {
    raw = JSON.parse(String(data));
  } catch {
    send(ws, { type: 'result', ok: false, error: 'invalid JSON' });
    return;
  }
  const id = typeof raw?.id === 'string' ? raw.id : undefined;
  if (raw?.type !== 'command') {
    send(ws, { type: 'result', id, ok: false, error: 'unknown message type' });
    return;
  }
  const command = parseRemoteCommand(raw);
  if (typeof command === 'string') {
    send(ws, { type: 'result', id, ok: false, error: command });
    return;
  }
  log.info(`[command] ${JSON.stringify(command)}`);
  try {
    await executeRemoteCommand(command);
    send(ws, { type: 'result', id, ok: true });
  } catch (e: any) {
    log.error(e);
    send(ws, { type: 'result', id, ok: false, error: e?.message ?? String(e) });
  }
  // 操作の結果を早めに返す
  broadcastIfChanged();
};

const stopServer = async () => {
  if (timer) clearInterval(timer);
  timer = null;
  const current = server;
  server = null;
  listening = false;
  if (!current) return;
  for (const ws of current.clients) ws.terminate();
  await new Promise<void>((resolve) => current.close(() => resolve()));
  log.info('stopped');
};

const startServer = () =>
  new Promise<void>((resolve) => {
    lastError = undefined;
    const wss = new WebSocketServer({
      host: '127.0.0.1',
      port: settings.port,
      // ブラウザからの接続には Origin が付く。Web ページから操作されないよう、Origin 付きの接続は断る
      verifyClient: (info: { origin?: string }) => !info.origin,
    });
    server = wss;
    wss.on('listening', () => {
      listening = true;
      log.info(`listening on 127.0.0.1:${settings.port}`);
      timer = setInterval(() => broadcastIfChanged(), STATE_CHECK_INTERVAL_MS);
      notifyStatus();
      resolve();
    });
    wss.on('error', (e: any) => {
      log.error(e);
      lastError = e?.code === 'EADDRINUSE' ? `ポート ${settings.port} は他のアプリが使っています` : (e?.message ?? String(e));
      listening = false;
      if (server === wss) server = null;
      wss.close();
      notifyStatus();
      resolve();
    });
    wss.on('connection', (ws) => {
      log.info(`client connected (${wss.clients.size})`);
      send(ws, { type: 'state', version: REMOTE_PROTOCOL_VERSION, state: buildRemoteState() });
      send(ws, { type: 'comments', reset: true, comments: getRemoteCommentHistory().slice(-REMOTE_COMMENT_HISTORY_ON_CONNECT) });
      ws.on('message', (data) => void handleMessage(ws, data));
      ws.on('close', () => {
        log.info(`client disconnected (${wss.clients.size})`);
        notifyStatus();
      });
      notifyStatus();
    });
  });

/** 設定に合わせて待ち受けを始める・止める */
const applySettings = async () => {
  await stopServer();
  lastError = undefined;
  if (settings.enabled) await startServer();
  notifyStatus();
};

const isValidPort = (port: unknown): port is number => typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;

/** IPC ハンドラを登録し、有効なら待ち受けを始める。main.ts の起動処理から一度だけ呼ぶ */
export const initRemoteControl = () => {
  settingsStore = new ElectronStore<{ remoteControl: RemoteControlSettings }>({
    name: 'unacast-remote-control',
    defaults: { remoteControl: { enabled: false, port: DEFAULT_REMOTE_CONTROL_PORT } },
  });
  const saved = settingsStore.get('remoteControl');
  settings = { enabled: saved?.enabled === true, port: isValidPort(saved?.port) ? saved.port : DEFAULT_REMOTE_CONTROL_PORT };

  ipcMain.handle(electronEvent.GET_REMOTE_CONTROL_STATUS, () => getStatus());
  ipcMain.handle(electronEvent.SET_REMOTE_CONTROL_SETTINGS, async (_event, patch: Partial<RemoteControlSettings>) => {
    const next: RemoteControlSettings = {
      enabled: typeof patch?.enabled === 'boolean' ? patch.enabled : settings.enabled,
      port: isValidPort(patch?.port) ? patch.port : settings.port,
    };
    const changed = next.enabled !== settings.enabled || next.port !== settings.port;
    settings = next;
    settingsStore?.set('remoteControl', settings);
    log.info(`[settings] ${JSON.stringify(settings)}`);
    if (changed) await applySettings();
    return getStatus();
  });
  subscribeRemoteComments((comments, reset) => {
    if (!server) return;
    for (const ws of server.clients) send(ws, { type: 'comments', reset, comments });
  });
  ipcMain.on(electronEvent.REMOTE_RENDERER_STATE, (_event, state: RendererRemoteState) => {
    rendererState = state;
    broadcastIfChanged();
  });

  void applySettings();
};
