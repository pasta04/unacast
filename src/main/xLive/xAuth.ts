/**
 * X のログイン状態 (配信ページのチャットを読むため)。
 *
 * X の配信ページは、ログインしていないとチャットが表示されないことがあるため、
 * アプリ内のウィンドウで X にログインしてもらい、そのセッション (persist:x) で配信ページを開く。
 * セッションは次回起動時も引き継ぐ。ログアウトするとセッションの保存内容を消す。
 */
import { BrowserWindow, ipcMain, session } from 'electron';
import electronlog from 'electron-log';
import { electronEvent } from '../const';
const log = electronlog.scope('xAuth');

export const X_PARTITION = 'persist:x';
const X_ORIGIN = 'https://x.com';

/**
 * X へのリクエストで使う User-Agent。
 * Electron の既定の User-Agent (Electron を名乗る) だと X に古いブラウザとして扱われることがあるため、同じバージョンの Chrome を名乗る
 */
export const xUserAgent = () => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

export type XLoginState = { loggedIn: boolean };

const xSession = () => {
  const ses = session.fromPartition(X_PARTITION);
  ses.setUserAgent(xUserAgent());
  return ses;
};

/** ログイン中は auth_token の Cookie がある */
export const getXLoginState = async (): Promise<XLoginState> => {
  const cookies = await xSession().cookies.get({ url: X_ORIGIN, name: 'auth_token' });
  return { loggedIn: cookies.length > 0 };
};

const notifyLoginState = async () => {
  const state = await getXLoginState();
  const main = globalThis.electron?.mainWindow;
  if (main && !main.isDestroyed()) main.webContents.send(electronEvent.X_LOGIN_STATE_UPDATED, state);
};

let loginWindow: BrowserWindow | null = null;

/** X にログインするウィンドウを開く。ログインが済んだら自動で閉じる */
const openLoginWindow = () => {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.show();
    loginWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 600,
    height: 800,
    title: 'unacast - X にログイン',
    webPreferences: {
      partition: X_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  loginWindow = win;

  // ログインできたら閉じる
  const checkTimer = setInterval(async () => {
    if (win.isDestroyed()) return;
    if ((await getXLoginState()).loggedIn) {
      log.info('logged in');
      win.close();
    }
  }, 1000);
  win.on('closed', () => {
    clearInterval(checkTimer);
    loginWindow = null;
    void notifyLoginState();
  });

  void win.loadURL(`${X_ORIGIN}/i/flow/login`, { userAgent: xUserAgent() }).catch((e) => log.warn(e));
};

const logout = async () => {
  await xSession().clearStorageData();
  log.info('logged out');
  await notifyLoginState();
};

export const registerXAuthHandlers = () => {
  ipcMain.handle(electronEvent.X_OPEN_LOGIN, () => openLoginWindow());
  ipcMain.handle(electronEvent.X_LOGOUT, () => logout());
  ipcMain.handle(electronEvent.GET_X_LOGIN_STATE, () => getXLoginState());
  ipcMain.handle(electronEvent.X_SHOW_PAGE, () => {
    globalThis.electron.xLiveChat?.showPage();
  });
};
