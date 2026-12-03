/**
 * YouTube Data API の API キー (利用者が自分の Google Cloud のプロジェクトで作ったもの) の保存。
 *
 * API キーは秘密の値なので、設定 (config) には入れない (MCP の get_config・ログ・設定画面の保存に出さないため)。
 * main 側の electron-store に、OS の暗号化 (Electron の safeStorage。Windows では DPAPI) をかけて保存する。
 * 暗号化を使えない環境では、そのまま保存する。
 */
import { ipcMain, safeStorage } from 'electron';
import ElectronStore from 'electron-store';
import axios from 'axios';
import electronlog from 'electron-log';
import { electronEvent } from '../const';
import { buildUrl, describeApiError, parseApiError } from './dataApi';
const log = electronlog.scope('youtubeApiKey');

type Saved = { value: string; encrypted: boolean } | null;

/** 設定画面に見せる状態 (キーそのものは見せない) */
export type YoutubeApiKeyState = { registered: boolean; /** キーの末尾 4 文字 */ hint?: string };
export type YoutubeApiKeyTestResult = { ok: boolean; message: string };

let store: ElectronStore<{ apiKey: Saved }> | null = null;
const getStore = () => (store ??= new ElectronStore<{ apiKey: Saved }>({ name: 'unacast-youtube-api', defaults: { apiKey: null } }));

/** 保存した API キー。無ければ undefined */
export const getYoutubeApiKey = (): string | undefined => {
  const saved = getStore().get('apiKey');
  if (!saved?.value) return undefined;
  if (!saved.encrypted) return saved.value;
  try {
    return safeStorage.decryptString(Buffer.from(saved.value, 'base64'));
  } catch (e) {
    log.warn(`API キーを復号できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
};

const getState = (): YoutubeApiKeyState => {
  const key = getYoutubeApiKey();
  return key ? { registered: true, hint: key.slice(-4) } : { registered: false };
};

/** API キーの形 (Google の API キーは AIza で始まる 39 文字) */
const isApiKeyShape = (key: string) => /^[\w-]{30,60}$/.test(key);

const setKey = (raw: unknown): { ok: boolean; message?: string; state: YoutubeApiKeyState } => {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!isApiKeyShape(key)) return { ok: false, message: 'API キーの形が正しくありません。Google Cloud のコンソールでコピーした API キーを貼り付けてください。', state: getState() };
  const encrypted = safeStorage.isEncryptionAvailable();
  getStore().set('apiKey', { value: encrypted ? safeStorage.encryptString(key).toString('base64') : key, encrypted });
  log.info(`API キーを保存しました (encrypted=${encrypted})`);
  return { ok: true, state: getState() };
};

const clearKey = (): YoutubeApiKeyState => {
  getStore().set('apiKey', null);
  log.info('API キーを削除しました');
  return getState();
};

/**
 * 保存した API キーで YouTube Data API を呼べるかを試す。
 * 1 ユニットの videos.list (YouTube で最初に公開された動画 1 件の ID だけ) を取る
 */
const testKey = async (): Promise<YoutubeApiKeyTestResult> => {
  const key = getYoutubeApiKey();
  if (!key) return { ok: false, message: 'API キーを登録していません。' };
  try {
    await axios.get(buildUrl('videos', { part: 'id', id: 'jNQXAC9IVRw' }, key), { timeout: 20000 });
    return { ok: true, message: 'YouTube Data API を使えます。' };
  } catch (e) {
    if (axios.isAxiosError(e) && e.response) {
      const parsed = parseApiError(e.response.status, e.response.data);
      log.warn(`API キーの確認に失敗: ${parsed.status} ${parsed.reason ?? ''}`);
      return { ok: false, message: describeApiError(parsed) };
    }
    return { ok: false, message: `YouTube Data API につながりませんでした。${e instanceof Error ? e.message : String(e)}` };
  }
};

export const registerYoutubeApiKeyHandlers = () => {
  ipcMain.handle(electronEvent.GET_YOUTUBE_API_KEY_STATE, () => getState());
  ipcMain.handle(electronEvent.SET_YOUTUBE_API_KEY, (_event, key: unknown) => setKey(key));
  ipcMain.handle(electronEvent.CLEAR_YOUTUBE_API_KEY, () => clearKey());
  ipcMain.handle(electronEvent.TEST_YOUTUBE_API_KEY, () => testKey());
};
