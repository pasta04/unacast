/**
 * X (旧 Twitter) のライブ配信のコメント取得 (試作)。
 *
 * X の公式 API (Activity API の broadcast.chat) は配信者本人の配信しか読めず、受け取りに公開サーバー (Webhook) が要る。
 * そこで、ほかのコメントビューアと同じく、配信ページを非表示のウィンドウで開いてチャット欄を読み取る。
 * - ページは X にログインしたセッション (xAuth.ts の persist:x) で開く
 * - ページに pageScript.ts のスクリプトを差し込み、一定間隔で新しいコメントを取り出す
 * - チャット欄が見つからない間 (配信前・終了後など) は、しばらくおきにページを読み込み直す
 */
import { BrowserWindow } from 'electron';
import electronlog from 'electron-log';
import { EventEmitter } from '../EventEmitter';
import { X_PAGE_SCRIPT, type XPageComment, type XPageDrainResult } from './pageScript';
import { X_PARTITION, xUserAgent } from './xAuth';
const log = electronlog.scope('xLive');

export type XCommentItem = XPageComment;

type EventMap = {
  start: [];
  /** チャット欄が見つからない (配信前・終了後・URL 違いなど) */
  wait: [];
  /** ログインを求められている */
  loginRequired: [];
  /** チャット欄が見つかった */
  open: [obj: { url: string }];
  comment: [item: XCommentItem];
  end: [reason?: string];
  error: [error: Error];
};

/**
 * 設定の入力 (ユーザー名・@ユーザー名・配信ページの URL) から開くページの URL を作る。
 * ユーザー名なら https://x.com/<ユーザー名>/live (配信中の放送) を開く
 */
export const resolveXLiveUrl = (input: string): string => {
  const value = (input ?? '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) {
    // twitter.com の URL も x.com に揃える
    return value.replace(/^https?:\/\/(www\.|mobile\.)?(twitter|x)\.com/i, 'https://x.com');
  }
  const name = value.replace(/^@+/, '').replace(/\/.*$/, '');
  return `https://x.com/${encodeURIComponent(name)}/live`;
};

class XLiveComment extends EventEmitter<EventMap> {
  /** 開くページの URL */
  readonly url: string;
  /** コメントを取り出す間隔 (ms) */
  pollInterval = 1000;
  /** チャット欄が見つからない時に読み込み直すまでの時間 (ms) */
  reloadInterval = 30000;

  private window: BrowserWindow | null = null;
  private pollTimer?: NodeJS.Timeout;
  private status: 'stop' | 'wait' | 'open' = 'stop';
  /** チャット欄が見つからなくなった時刻 (見つかっている間は null) */
  private noChatSince: number | null = null;
  private polling = false;
  /**
   * stop() 済みかどうか。直接 `this.status === 'stop'` で判定すると、
   * await を跨いだ TypeScript の型 narrowing が効いてしまうので、関数経由で取り出す
   */
  private isStopped = (): boolean => this.status === 'stop';
  /** 最後に知らせた待ち状態 (同じ状態を毎回知らせないため) */
  private lastWaitNotice: 'wait' | 'loginRequired' | null = null;

  constructor(options: { target: string }) {
    super();
    this.url = resolveXLiveUrl(options.target);
    if (!this.url) throw TypeError('Required target.');
  }

  public start() {
    if (this.status !== 'stop') return;
    this.status = 'wait';
    this.emit('start');
    this.openWindow();
    this.noChatSince = Date.now();
    this.pollTimer = setInterval(() => void this.poll(), this.pollInterval);
  }

  public stop() {
    this.status = 'stop';
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
    this.emit('end');
  }

  /** 読み取りに使っているページを表示する (うまく取れない時の確認用) */
  public showPage() {
    if (this.window && !this.window.isDestroyed()) {
      this.window.show();
      this.window.focus();
    }
  }

  private openWindow() {
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      title: 'unacast - X の配信ページ (コメント取得用)',
      webPreferences: {
        partition: X_PARTITION,
        // 非表示でもチャットの描画とタイマーを止めない
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setMenuBarVisibility(false);
    win.webContents.setAudioMuted(true);
    // 表示した後に閉じられても取得は続けたいので、閉じる代わりに隠す
    win.on('close', (e) => {
      if (this.status !== 'stop') {
        e.preventDefault();
        win.hide();
      }
    });
    // ページ内のリンクで新しいウィンドウを開かせない
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('render-process-gone', (_e, details) => {
      log.warn(`render process gone: ${details.reason}`);
      this.reload();
    });
    this.window = win;
    void this.load();
  }

  private async load() {
    if (!this.window || this.window.isDestroyed()) return;
    try {
      await this.window.loadURL(this.url, { userAgent: xUserAgent() });
    } catch (e) {
      // SPA の途中のリダイレクトなどでも reject されるので、ログだけ残してポーリングに任せる
      log.warn(`loadURL failed: ${(e as Error).message}`);
    }
  }

  private reload() {
    if (this.status === 'stop') return;
    if (!this.window || this.window.isDestroyed()) {
      this.openWindow();
      return;
    }
    void this.load();
  }

  private async poll() {
    if (this.polling || this.status === 'stop' || !this.window || this.window.isDestroyed()) return;
    this.polling = true;
    try {
      const result = (await this.window.webContents.executeJavaScript(X_PAGE_SCRIPT, true)) as XPageDrainResult;
      if (this.isStopped()) return;
      this.handleResult(result);
    } catch (e) {
      // 読み込み中は実行できないことがある
      log.debug(`poll failed: ${(e as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  private handleResult(result: XPageDrainResult) {
    if (result.hasChat) {
      this.noChatSince = null;
      if (this.status !== 'open') {
        this.status = 'open';
        this.lastWaitNotice = null;
        log.info(`chat found: ${result.url}`);
        this.emit('open', { url: result.url });
      }
      for (const item of result.comments) {
        this.emit('comment', item);
      }
      return;
    }

    // チャット欄が見つからない
    if (this.status === 'open') {
      log.info('chat lost');
      this.status = 'wait';
      this.noChatSince = Date.now();
    }
    const notice = result.loginRequired ? 'loginRequired' : 'wait';
    if (notice !== this.lastWaitNotice) {
      this.lastWaitNotice = notice;
      this.emit(notice);
    }
    if (this.noChatSince !== null && Date.now() - this.noChatSince > this.reloadInterval) {
      log.info('reload page');
      this.noChatSince = Date.now();
      this.reload();
    }
  }
}

export default XLiveComment;
