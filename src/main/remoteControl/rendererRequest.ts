/**
 * main から設定画面 (renderer) に問い合わせ、答えを待つ。
 *
 * 設定の本体は設定画面が持っているので、設定の取得・変更 (MCP サーバー・Stream Deck から) は設定画面に頼む。
 */
import { ipcMain } from 'electron';
import { electronEvent, type StartServerResult } from '../const';
import type { ConfigPatchResult } from './configSchema';

/** 問い合わせの種類と、その答え */
export type RendererRequests = {
  /** 適用済みの設定と、設定画面に未適用の編集があるか */
  'config.get': { payload: undefined; result: { config: Record<string, unknown>; dirty: boolean } };
  /** 設定を変える (変えた項目だけを保存・反映する) */
  'config.patch': { payload: unknown; result: ConfigPatchResult };
  /** サーバーを起動し、起動し終えるか失敗するまで待つ */
  'server.start': { payload: undefined; result: StartServerResult };
};

export type RendererRequestMessage = { id: number; method: keyof RendererRequests; payload: unknown };
export type RendererResponseMessage = { id: number; result?: unknown; error?: string };

const TIMEOUT_MS = 5000;

let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
let registered = false;

const register = () => {
  if (registered) return;
  registered = true;
  ipcMain.on(electronEvent.REMOTE_RESPONSE, (_event, message: RendererResponseMessage) => {
    const p = pending.get(message.id);
    if (!p) return;
    pending.delete(message.id);
    clearTimeout(p.timer);
    if (message.error) p.reject(new Error(message.error));
    else p.resolve(message.result);
  });
};

/** 設定画面に問い合わせる。設定画面が開いていない・答えない時は失敗する */
export const requestRenderer = <M extends keyof RendererRequests>(
  method: M,
  payload: RendererRequests[M]['payload'],
  timeoutMs = TIMEOUT_MS,
): Promise<RendererRequests[M]['result']> => {
  register();
  const win = globalThis.electron?.mainWindow;
  if (!win || win.isDestroyed()) return Promise.reject(new Error('設定画面が開いていません'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('設定画面から応答がありません'));
    }, timeoutMs);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    win.webContents.send(electronEvent.REMOTE_REQUEST, { id, method, payload } satisfies RendererRequestMessage);
  });
};
