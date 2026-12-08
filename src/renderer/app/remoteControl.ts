/**
 * Stream Deck などからのリモート操作の、設定画面 (renderer) 側の処理。
 *
 * - 取得先の接続状態や設定値など、設定画面が持っている状態を main へ送る (main が Stream Deck へ届ける)
 * - サーバーの起動・停止と設定の変更を、設定画面のボタンと同じ処理で行う
 *
 * 設定の変更は、その項目だけを「適用済み」にして保存・反映する (applyChatWindowCss と同じ考え方)。
 * 設定画面で編集中のほかの項目は保存も反映もしない。
 */
import electron from 'electron';
import electronlog from 'electron-log/renderer';
import { electronEvent } from '../../main/const';
import { REMOTE_SOURCES, type RemoteConfigChange, type RemoteSource } from '../../main/remoteControl/protocol';
import type { RendererRemoteCommand, RendererRemoteState } from '../../main/remoteControl';
import type { RendererRequestMessage, RendererResponseMessage } from '../../main/remoteControl/rendererRequest';
import { validateConfigPatch, type ConfigPatchResult } from '../../main/remoteControl/configSchema';
import { useAppStore, type ConnectionStatusKey, type StoreState } from './store';
import { loadConfigFromStorage, saveConfigToStorage, type AppConfig } from './config';
import { getStatusColor } from './sections/common';
import { sendApplyConfig, sendChatWindowCss, sendCommentTest, sendOpenThreadBrowser } from './ipc';
import { canStartServer, startServer, stopServer } from './serverActions';

const log = electronlog.scope('remoteControl');
const ipcRenderer = electron.ipcRenderer;

/** ダイヤルを回し続けた時に、反映を何度も繰り返さないよう待つ時間 */
const APPLY_DEBOUNCE_MS = 200;

/** 取得先ごとの、設定画面の status のキーと設定済みかの判定 */
const sourceStatus: Record<RemoteSource, { status: ConnectionStatusKey; configured: (c: AppConfig) => boolean }> = {
  bbs: { status: 'bbs', configured: (c) => !!c.url },
  jpnkn: { status: 'jpnknFast', configured: (c) => !!c.jpnknFastBoardId },
  youtube: { status: 'youtube', configured: (c) => !!(c.youtubeLiveId || c.youtubeId) },
  twitch: { status: 'twitch', configured: (c) => !!c.twitchId },
  niconico: { status: 'niconico', configured: (c) => !!c.niconicoId },
  twitcasting: { status: 'twitcasting', configured: (c) => !!c.twitcastingId },
  x: { status: 'x', configured: (c) => !!c.xLiveTarget },
  stt: { status: 'stt', configured: (c) => !!c.sherpaStt?.enable },
};

const levelOf = { green: 'ok', red: 'error', gray: 'idle' } as const;

/** 設定画面の状態から、main へ送る状態を作る。設定値は「適用済み」の値を使う */
export const buildRendererRemoteState = (s: StoreState): RendererRemoteState => {
  const c = s.appliedConfig;
  const sources = Object.fromEntries(
    REMOTE_SOURCES.map((source) => {
      const def = sourceStatus[source];
      const configured = def.configured(c);
      const message = s.status[def.status];
      return [source, { configured, level: levelOf[getStatusColor(message, configured)], message, broadcast: c.sourceFilter?.broadcast?.[source] !== false }];
    }),
  ) as RendererRemoteState['sources'];
  return {
    serverRunning: s.isServerRunning,
    canStart: s.isConfigReady && !s.isServerRunning && !s.isServerStarting && !!s.config.port,
    sources,
    speechVolume: c.bouyomiVolume,
    se: { enabled: c.playSe, volume: c.playSeVolume },
    thread: { title: s.status.bbsTitle, limit: c.notifyThreadResLimit > 0 ? c.notifyThreadResLimit : 1000 },
    // 表示順 (dispSort: true = 最新が下)。チャットウィンドウと同じく適用済みの値を使う
    newestOnTop: !c.dispSort,
  };
};

/** 設定の変更を、変える項目だけの差分にする */
export const toConfigPatch = (change: RemoteConfigChange, base: AppConfig): Partial<AppConfig> => {
  switch (change.key) {
    case 'sourceBroadcast':
      return { sourceFilter: { ...base.sourceFilter, broadcast: { ...base.sourceFilter?.broadcast, [change.source]: change.value } } };
    default:
      return { [change.key]: change.value };
  }
};

let applyTimer: ReturnType<typeof setTimeout> | null = null;

/** 設定の1項目を変えて、保存・反映する */
const applyConfigChange = (change: RemoteConfigChange) => {
  const state = useAppStore.getState();
  const appliedConfig = { ...state.appliedConfig, ...toConfigPatch(change, state.appliedConfig) };
  // 設定画面の表示も合わせる (編集中のほかの項目はそのまま)
  const config = { ...state.config, ...toConfigPatch(change, state.config) };
  useAppStore.setState({ config, appliedConfig });
  const stored = loadConfigFromStorage();
  saveConfigToStorage({ ...stored, ...toConfigPatch(change, stored) });

  scheduleApply();
};

/** 反映 (設定画面の「適用」と同じ) を、少し待ってからまとめて行う */
const scheduleApply = () => {
  if (applyTimer) clearTimeout(applyTimer);
  applyTimer = setTimeout(() => {
    applyTimer = null;
    sendApplyConfig(useAppStore.getState().appliedConfig);
  }, APPLY_DEBOUNCE_MS);
};

/**
 * 外部 (MCP サーバー・Stream Deck) からの設定の変更を確かめ、変えた項目だけを保存・反映する。
 * 入れ子の項目は、適用済みの値・設定画面の値・保存済みの値それぞれに対して変える部分だけを当てるので、
 * 設定画面で編集中のほかの項目は消えない
 */
export const applyConfigPatch = (input: unknown): ConfigPatchResult => {
  const state = useAppStore.getState();
  // 設定画面で起動中に変えられない項目は、ここでも断る
  const applied = validateConfigPatch(input, state.appliedConfig as unknown as Record<string, unknown>, state.isServerRunning || state.isServerStarting);
  if (!applied.ok || applied.changed.length === 0) return applied;
  const edited = validateConfigPatch(input, state.config as unknown as Record<string, unknown>);
  const stored = loadConfigFromStorage();
  const storedPatch = validateConfigPatch(input, stored as unknown as Record<string, unknown>);
  useAppStore.setState({
    appliedConfig: { ...state.appliedConfig, ...applied.patch },
    config: { ...state.config, ...(edited.ok ? edited.patch : applied.patch) },
  });
  saveConfigToStorage({ ...stored, ...(storedPatch.ok ? storedPatch.patch : applied.patch) });
  log.info(`[config.patch] ${applied.changed.join(', ')}`);
  // チャットウィンドウの CSS は「適用」とは別に送る (設定画面の「チャットウィンドウのスタイル」と同じ)
  if (applied.changed.includes('chatWindowCss')) sendChatWindowCss(useAppStore.getState().appliedConfig.chatWindowCss);
  scheduleApply();
  return applied;
};

/** main からの問い合わせに答える (時間のかかるものは Promise を返す) */
const handleRequest = (request: RendererRequestMessage): unknown => {
  switch (request.method) {
    case 'config.get': {
      const s = useAppStore.getState();
      return { config: s.appliedConfig, dirty: JSON.stringify(s.config) !== JSON.stringify(s.appliedConfig) };
    }
    case 'config.patch':
      return applyConfigPatch(request.payload);
    case 'server.start':
      log.info('[request] server.start');
      return startServer();
    default:
      throw new Error(`unknown request: ${String(request.method)}`);
  }
};

const executeCommand = (command: RendererRemoteCommand) => {
  log.info(`[command] ${JSON.stringify(command)}`);
  switch (command.command) {
    case 'server.start':
      if (!canStartServer()) log.warn('サーバーを起動できる状態ではありません');
      else void startServer();
      break;
    case 'server.stop':
      // 停止の確認ダイアログが開いていれば閉じる
      useAppStore.getState().setConfirmStopOpen(false);
      void stopServer();
      break;
    case 'config.set':
      applyConfigChange(command);
      break;
    case 'thread.openBrowser': {
      const { url } = useAppStore.getState().config;
      if (url) sendOpenThreadBrowser('bbs', url);
      break;
    }
    case 'comment.test':
      // 設定画面の「テスト」と同じく、設定画面の今の値でテストのコメントを流す
      sendCommentTest(useAppStore.getState().config);
      break;
  }
};

/** リモート操作の受け付けと状態の送信を始める。アプリ起動時に一度だけ呼ぶ */
export const initRemoteControl = () => {
  ipcRenderer.on(electronEvent.REMOTE_COMMAND, (_event: unknown, command: RendererRemoteCommand) => executeCommand(command));
  ipcRenderer.on(electronEvent.REMOTE_REQUEST, async (_event: unknown, request: RendererRequestMessage) => {
    let response: RendererResponseMessage;
    try {
      response = { id: request.id, result: await handleRequest(request) };
    } catch (e) {
      log.error(e);
      response = { id: request.id, error: e instanceof Error ? e.message : String(e) };
    }
    ipcRenderer.send(electronEvent.REMOTE_RESPONSE, response);
  });

  let last = '';
  const sync = (s: StoreState) => {
    const state = buildRendererRemoteState(s);
    const json = JSON.stringify(state);
    if (json === last) return;
    last = json;
    ipcRenderer.send(electronEvent.REMOTE_RENDERER_STATE, state);
  };
  sync(useAppStore.getState());
  useAppStore.subscribe(sync);
};
