import { EventEmitter } from '../EventEmitter';
import axios from 'axios';
import { actionToRenderer, CommentItem, getContinuation, parseData } from './parser';
import { FALLBACK_CLIENT_VERSION, parseWatchPage } from './watchPage';
import { sleep } from '../util';
import electronlog from 'electron-log';
const log = electronlog.scope('Youtube-chat');

/**
 * 接続を始められなかった時の再試行間隔。失敗が続くほど倍にしていき、上限で止める。
 * YouTube にボット確認を求められている時などに、短い間隔で取り直し続けて確認を長引かせないため。
 * 接続できたら最小値に戻す。
 */
const RETRY_MIN_MS = 2 * 1000;
const RETRY_MAX_MS = 60 * 1000;

/**
 * YouTube にログイン中なら要求して応答の本文を返し、ログインしていなければ undefined を返す。
 * undefined の時は、今まで通り axios で要求する
 */
export type YoutubeRequester = (req: { method: 'GET' | 'POST'; url: string; headers?: Record<string, string>; body?: string }) => Promise<string | undefined>;

/** ボット確認 (「ログインして bot ではないことを確認してください」など) を求められた時のエラー */
const botCheckError = (reason: string) =>
  new Error(
    `YouTube にボット確認を求められています (${reason})。設定の Youtube のクッキーのボタンから、ブラウザで YouTube にログインした時の Cookie を取り込むか、取得方法を YouTube Data API に切り替えてください。このまま自動で再接続を続けます`,
  );

export type YoutubeChatEvents = {
  start: [message: string];
  end: [reason?: string];
  firstComment: [item: CommentItem];
  comment: [item: CommentItem];
  open: [obj: { liveId: string; number: number }];
  error: [error: Error];
  wait: [];
};

/**
 * YouTubeライブチャット取得イベント
 */
export class LiveChat extends EventEmitter<YoutubeChatEvents> {
  private static readonly baseHeaders = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/75.0.3770.142 Safari/537.36',
    'Content-Type': 'application/json',
  };
  /** チャンネルID */
  public readonly channelId?: string;
  /** 配信ID */
  public liveId?: string;
  /** コメントAPIKey */
  private commentApiKey = '';
  /** 自分の取得位置を表すID */
  private continuation = '';
  /** 表示済みのコメントID */
  private displayedId: { [commentId: string]: true } = {};
  private isFirst = true;
  private observer?: NodeJS.Timeout;
  /** 停止要求をされた */
  private isStop = false;
  /** 次に接続を再試行するまでの待ち時間 */
  private retryDelayMs = RETRY_MIN_MS;
  /** コメント取得 API に送るクライアントバージョン (配信ページから取得した現在の値) */
  private clientVersion = FALLBACK_CLIENT_VERSION;
  private readonly loggedInRequest: YoutubeRequester;

  constructor(
    options: ({ channelId: string } | { liveId: string }) & { request?: YoutubeRequester },
    private interval = 5000,
  ) {
    super();
    this.loggedInRequest = options.request ?? (async () => undefined);
    if ('channelId' in options) {
      this.channelId = options.channelId;
    } else if ('liveId' in options) {
      this.liveId = options.liveId;
    } else {
      throw TypeError('Required channelId or liveId.');
    }
  }

  public start() {
    this.isFirst = true;
    this.isStop = false;
    this.commentApiKey = '';
    this.continuation = '';
    this.retryDelayMs = RETRY_MIN_MS;
    this.fetchLiveId();
  }

  private async fetchLiveId() {
    if (this.isStop) return;
    if (this.channelId) {
      const url = `https://www.youtube.com/channel/${this.channelId}/live`;
      try {
        const liveRes = { data: await this.getText(url, LiveChat.baseHeaders) };

        // ボット確認を求められていると、配信中でも確認画面が返り、配信が見つからないように見える。
        // 「配信が見つからない」と区別できるよう、確認を求められていることを伝える
        const loginRequiredReason = parseWatchPage(liveRes.data).loginRequiredReason;
        if (loginRequiredReason) {
          this.emit('error', botCheckError(loginRequiredReason));
          await this.waitBeforeRetry();
          this.fetchLiveId();
          return;
        }

        // ライブが始まってなくて、チャンネルのトップに飛ばされているケース
        if (!liveRes.data.match(/liveChatHeaderRenderer/)) {
          // 配信が開始してないパターンが考えられるのでリトライ
          this.emit('error', new Error('Live stream not found'));
          await this.waitBeforeRetry();
          this.fetchLiveId();
          return;
        }
        this.liveId = liveRes.data.match(/videoId":"(.+?)"/)?.[1] as string;
      } catch (e) {
        // チャンネルID自体が違うのはもうどうしようもないので止める
        this.emit('error', new Error(`connection error url = ${url}`));
        return;
      }
    }

    if (this.liveId) {
      try {
        const init = await this.getInitParam();
        if (init.api && init.continuation) {
          this.commentApiKey = init.api;
          this.continuation = init.continuation;
          this.retryDelayMs = RETRY_MIN_MS;
          this.observer = setInterval(() => this.fetchChat(), this.interval);
          this.emit('start', this.liveId);
        } else {
          // 配信ページはあるのに何らかの理由でAPIKeyが取れなかった
          this.emit('error', new Error(`failed fetch apikey liveId=${this.liveId}`));
          await this.waitBeforeRetry();
          this.fetchLiveId();
        }
      } catch (e: any) {
        // 考えられるのは、LiveIdを指定していて、ページが取れたが、isLiveNowがfalseだった時
        this.emit('error', new Error(e.message));
        await this.waitBeforeRetry();
        this.fetchLiveId();
      }
    } else {
      // 配信が開始してないパターンが考えられるのでリトライ
      this.emit('error', new Error('Live stream not found'));
      await this.waitBeforeRetry();
      this.fetchLiveId();
    }
  }

  /** GET して本文を返す。ログイン中は取り込んだ Cookie のセッションで、そうでなければ axios で要求する */
  private async getText(url: string, headers: Record<string, string>): Promise<string> {
    const text = await this.loggedInRequest({ method: 'GET', url, headers });
    if (text !== undefined) return text;
    return (await axios.get<string>(url, { headers, responseType: 'text' })).data;
  }

  /** JSON を POST して、応答の JSON を返す。ログイン中は取り込んだ Cookie のセッションで要求する */
  private async postJson<T>(url: string, body: string, headers: Record<string, string>): Promise<T> {
    const text = await this.loggedInRequest({ method: 'POST', url, headers, body });
    if (text !== undefined) return JSON.parse(text) as T;
    return (await axios.post<T>(url, body, { headers })).data;
  }

  /** 再試行の前に待つ。待つたびに次の待ち時間を倍にする (上限 RETRY_MAX_MS) */
  private async waitBeforeRetry() {
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(delay * 2, RETRY_MAX_MS);
    if (delay > RETRY_MIN_MS) log.info(`retry in ${delay / 1000}s`);
    await sleep(delay);
  }

  public stop(reason?: string) {
    this.isStop = true;
    if (this.observer) {
      clearInterval(this.observer);
      this.emit('end', reason);
    }
    this.displayedId = {};
  }

  private async getInitParam(): Promise<{ api: string; continuation: string }> {
    const url = `https://www.youtube.com/watch?v=${this.liveId}`;
    // 配信ページは従来ヘッダ無しで取得している。ログイン中は取り込んだ Cookie のセッションで取得する
    const page = parseWatchPage(await this.getText(url, {}));

    // ボット確認 (「ログインして bot ではないことを確認してください」) などでログインを求められると、
    // 配信ページの代わりに確認画面が返り、コメント取得に必要な情報が入っていない
    if (page.loginRequiredReason) throw botCheckError(page.loginRequiredReason);
    // 配信中か確認。配信中でなければエラーとみなす
    if (page.isLiveNow === false) throw new Error(`liveId = ${this.liveId} is not Live Now`);

    log.debug(`key is ${page.apiKey}`);
    log.debug(`initial continuation is ${page.continuation}`);
    if (page.clientVersion) {
      this.clientVersion = page.clientVersion;
      log.debug(`clientVersion is ${page.clientVersion}`);
    }
    return { api: page.apiKey ?? '', continuation: page.continuation ?? '' };
  }

  private async fetchChat() {
    const url = `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${this.commentApiKey}`;
    let res: { data: GetLiveChatResponse };
    try {
      const reqBody: GetLiveChageRequestBody = {
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: this.clientVersion,
            timeZone: 'Asia/Tokyo',
            utcOffsetMinutes: 540,
            mainAppWebInfo: {
              graftUrl: `https://www.youtube.com/live_chat?continuation=`, // なんとcontinuationパラメータが空でも通る
            },
          },
          request: {
            useSsl: true,
          },
        },
        continuation: this.continuation,
      };
      log.debug(`POST ${url}`);
      res = {
        data: await this.postJson<GetLiveChatResponse>(url, JSON.stringify(reqBody), LiveChat.baseHeaders).catch((error: any) => {
          throw new Error(error.message);
        }),
      };
      // log.debug(JSON.stringify(res.data.continuationContents));

      const con = getContinuation(res.data);
      if (!con) throw new Error('getContinuation error');
      log.debug(`next continuation is ${con}`);
      this.continuation = con;

      let temp = res.data.continuationContents.liveChatContinuation.actions ?? [];
      if (temp.length === 0) return;

      if (this.isFirst) {
        // 初回のみ、actions配列の末尾は入室メッセージみたいなやつなので除外する
        temp = temp.slice(0, -1);
      }
      temp = temp.filter((v: Action) => {
        const messageRenderer = actionToRenderer(v);
        return messageRenderer !== null && messageRenderer;
      });

      const items = temp.map((v: Action) => parseData(v));

      // 初回取得の場合は初期データとして出力
      items.forEach((v) => {
        if (v) {
          if (this.isFirst) {
            this.emit('firstComment', v);
          } else {
            // 表示済みならスキップ
            if (!this.displayedId[v.id]) {
              this.emit('comment', v);
            }
          }
        }
      });
      this.isFirst = false;

      // 末尾のidを取得
      log.info(`items = ${items.length}`);
      items.forEach((v) => {
        const id = v?.id;
        if (id) this.displayedId[id] = true;
      });
    } catch (e) {
      log.error(e);
      if (res!) {
        log.error(JSON.stringify(res.data));
      }
      this.emit('error', new Error(`Error occured at fetchchat url=${url}`));
    }
  }

  public on(event: 'firstComment', listener: (comment: CommentItem) => void): this;
  public on(event: 'comment', listener: (comment: CommentItem) => void): this;
  public on(event: 'start', listener: (liveId: string) => void): this;
  public on(event: 'end', listener: (reason?: string) => void): this;
  public on(event: 'error', listener: (err: Error) => void): this;
  public on(event: keyof YoutubeChatEvents, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }
}
