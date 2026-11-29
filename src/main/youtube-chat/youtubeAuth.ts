/**
 * YouTube のログイン状態 (ボット確認への対処)。
 *
 * YouTube にボット確認 (「ログインして bot ではないことを確認してください」) を求められた時の対処として、
 * ログイン済みのユーザーとしてページ解析・コメント取得をできるようにする。
 *
 * Google は、アプリに組み込まれたブラウザ (Electron の BrowserWindow) からのログインを
 * 「安全でない可能性があるブラウザ」として拒否するため、アプリの中ではログインしない。
 * 利用者がふだんのブラウザで YouTube にログインし、その Cookie をファイルに書き出して取り込む。
 * Cookie は専用のセッション (partition) に保存し、次回起動時も引き継ぐ。削除するとそのセッションの保存内容を消す。
 */
import { ipcMain, session } from 'electron';
import electronlog from 'electron-log';
import { electronEvent } from '../const';
import { isCookieOf, parseCookieFile, type ParsedCookie } from './cookieFile';
import { buildSapisidHash, YOUTUBE_ORIGIN } from './sapisidHash';
const log = electronlog.scope('youtubeAuth');

const PARTITION = 'persist:youtube';
/** 取り込む Cookie のサイト。YouTube のログインには google.com の Cookie も使われる */
const COOKIE_SITES = ['youtube.com', 'google.com'];

/**
 * YouTube へのリクエストで使う User-Agent。
 * Cookie を書き出したブラウザに近づけるため、同じバージョンの Chrome を名乗る
 */
export const youtubeUserAgent = () => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

export type YoutubeLoginState = { loggedIn: boolean };

/** Cookie の取り込みの結果 */
export type YoutubeCookieImportResult = { ok: true; count: number } | { ok: false; message: string };

const youtubeSession = () => {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(youtubeUserAgent());
  return ses;
};

const SAPISID_NAMES = ['SAPISID', '__Secure-3PAPISID'];
const pickSapisid = (cookies: { name: string; value: string }[]) => (cookies.find((c) => c.name === SAPISID_NAMES[0]) ?? cookies.find((c) => c.name === SAPISID_NAMES[1]))?.value;

export const getLoginState = async (): Promise<YoutubeLoginState> => ({
  loggedIn: !!pickSapisid(await youtubeSession().cookies.get({ url: YOUTUBE_ORIGIN })),
});

/** YouTube への 1 回の要求 */
export type YoutubeRequest = { method: 'GET' | 'POST'; url: string; headers?: Record<string, string>; body?: string };
/**
 * ログイン中なら YouTube に要求して、応答の本文を返す。ログインしていなければ undefined (呼ぶ側が今まで通りに要求する)。
 * 応答が成功 (2xx) でなければ例外にする
 */
export type YoutubeRequester = (req: YoutubeRequest) => Promise<string | undefined>;

/**
 * 取り込んだ Cookie のセッションで YouTube に要求する (ログイン中のみ)。
 *
 * Node の HTTP (axios) で Cookie を手で付けて送ると、ログイン中の YouTube の応答はヘッダが大きく
 * (Set-Cookie などで 16KB を超え)、Node が「Header overflow」で読めなかった。
 * Electron のセッションの fetch (Chromium の通信) なら読めるうえ、Cookie を自動で付け、
 * YouTube が返し直す Cookie (ログイン状態を保つためのもの) も自動で保存し直す。
 */
export const youtubeSessionRequest: YoutubeRequester = async ({ method, url, headers, body }) => {
  const ses = youtubeSession();
  const sapisid = pickSapisid(await ses.cookies.get({ url: YOUTUBE_ORIGIN }));
  if (!sapisid) return undefined;
  // User-Agent はセッションのもの (youtubeUserAgent) を使う。Cookie はセッションが付ける
  const rest = Object.fromEntries(Object.entries(headers ?? {}).filter(([k]) => !/^(user-agent|cookie)$/i.test(k)));
  const res = await ses.fetch(url, {
    method,
    body,
    credentials: 'include',
    headers: {
      ...rest,
      Authorization: buildSapisidHash(sapisid, Math.floor(Date.now() / 1000)),
      'X-Origin': YOUTUBE_ORIGIN,
      Origin: YOUTUBE_ORIGIN,
      'X-Goog-AuthUser': '0',
    },
  });
  if (!res.ok) throw new Error(`Request failed with status code ${res.status}`);
  return res.text();
};

const notify = async () => {
  const state = await getLoginState();
  const win = globalThis.electron?.mainWindow;
  if (win && !win.isDestroyed()) win.webContents.send(electronEvent.YOUTUBE_LOGIN_STATE_UPDATED, state);
};

/** 読んだ Cookie を、Electron のセッションに入れる形にする */
const toCookieDetails = (c: ParsedCookie): Electron.CookiesSetDetails => {
  const host = c.domain.replace(/^\./, '');
  // 先頭が「.」の Cookie はサブドメインも含む。__Host- で始まる Cookie はドメインを付けてはいけない
  const domain = c.domain.startsWith('.') && !c.name.startsWith('__Host-') ? c.domain : undefined;
  return {
    url: `https://${host}${c.path.startsWith('/') ? c.path : `/${c.path}`}`,
    name: c.name,
    value: c.value,
    ...(domain ? { domain } : {}),
    path: c.path,
    secure: c.secure || c.name.startsWith('__Secure-') || c.name.startsWith('__Host-'),
    httpOnly: c.httpOnly,
    ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}),
  };
};

/**
 * ブラウザから書き出した Cookie のファイルの中身を取り込む。
 * youtube.com・google.com の Cookie だけを、前に取り込んだ分を消してから入れる。
 * ログインに要る Cookie (SAPISID) が無ければ、何も変えずに理由を返す
 */
const importCookies = async (text: string): Promise<YoutubeCookieImportResult> => {
  const parsed = parseCookieFile(typeof text === 'string' ? text : '');
  if (parsed.length === 0) return { ok: false, message: 'Cookie を読み取れませんでした。cookies.txt (Netscape 形式) か JSON 形式のファイルを選んでください。' };
  const now = Date.now() / 1000;
  const cookies = parsed.filter((c) => COOKIE_SITES.some((site) => isCookieOf(c, site)) && !(c.expirationDate && c.expirationDate < now));
  if (cookies.length === 0) return { ok: false, message: 'youtube.com の Cookie が入っていません。YouTube を開いた状態で書き出したファイルを選んでください。' };
  if (!pickSapisid(cookies.filter((c) => isCookieOf(c, 'youtube.com')))) {
    return { ok: false, message: 'ログインしている時の Cookie (SAPISID) が見つかりません。ブラウザで YouTube にログインしてから書き出してください。' };
  }

  const ses = youtubeSession();
  await ses.clearStorageData({ storages: ['cookies'] });
  let count = 0;
  for (const c of cookies) {
    try {
      await ses.cookies.set(toCookieDetails(c));
      count++;
    } catch (e) {
      // 名前と失敗した理由だけを残す (値はログに出さない)
      log.warn(`cookie import failed: ${c.name} (${c.domain}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await ses.cookies.flushStore();
  const state = await getLoginState();
  log.info(`cookies imported: ${count}/${cookies.length}, loggedIn=${state.loggedIn}`);
  await notify();
  if (!state.loggedIn) return { ok: false, message: 'Cookie を取り込みましたが、ログインしている状態になりませんでした。もう一度書き出してから取り込んでください。' };
  return { ok: true, count };
};

/** ログインできているかを試した結果 */
export type YoutubeLoginTestResult = { ok: boolean; message: string };

/**
 * 取り込んだ Cookie で YouTube にログインした状態になっているかを試す。
 * YouTube のトップページを取り (読むだけ)、ページに埋め込まれた LOGGED_IN の値を見る
 */
const testLogin = async (): Promise<YoutubeLoginTestResult> => {
  if (!(await getLoginState()).loggedIn) return { ok: false, message: 'Cookie を取り込んでいません。' };
  try {
    const html = await youtubeSessionRequest({ method: 'GET', url: `${YOUTUBE_ORIGIN}/` });
    const loggedIn = /"LOGGED_IN"\s*:\s*(true|false)/.exec(html ?? '')?.[1];
    log.info(`login test: LOGGED_IN=${loggedIn ?? '(not found)'}`);
    if (loggedIn === 'true') return { ok: true, message: 'YouTube にログインした状態で接続できています。' };
    if (loggedIn === 'false') {
      return {
        ok: false,
        message: 'YouTube にログインした状態になっていません。Cookie が古くなっているかもしれません。ブラウザで YouTube を開き直してから、もう一度書き出して取り込んでください。',
      };
    }
    return { ok: false, message: 'ログインしているかを確かめられませんでした。時間をおいて、もう一度試してください。' };
  } catch (e) {
    log.warn(e);
    return { ok: false, message: `YouTube につながりませんでした。${e instanceof Error ? e.message : String(e)}` };
  }
};

/** 取り込んだ Cookie を消す */
const clearCookies = async () => {
  await youtubeSession().clearStorageData();
  log.info('cookies cleared');
  await notify();
};

export const registerYoutubeAuthHandlers = () => {
  ipcMain.handle(electronEvent.YOUTUBE_IMPORT_COOKIES, (_event, text: string) => importCookies(text));
  ipcMain.handle(electronEvent.YOUTUBE_CLEAR_COOKIES, () => clearCookies());
  ipcMain.handle(electronEvent.YOUTUBE_TEST_LOGIN, () => testLogin());
  ipcMain.handle(electronEvent.GET_YOUTUBE_LOGIN_STATE, () => getLoginState());
};
