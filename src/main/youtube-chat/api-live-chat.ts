/**
 * YouTube Data API v3 (公式 API) でライブチャットを取得する。
 *
 * ページから取得する LiveChat と同じイベントを出すので、呼び出し側は取得方法を意識しなくてよい。
 * 公式 API なのでボット確認は起きないが、呼び出しごとに API キーの割り当てを消費する (dataApi.ts)。
 *
 * 1. 配信を探す: LiveID なら videos.list、チャンネル ID ならアップロード動画の再生リストの新しい順に videos.list で配信中のものを探す
 *    (search.list は 100 ユニットかかるため使わない)。見つからなければ間隔を空けて探し直す。
 *    チャンネル ID で配信中のものが無ければ、開始前の待機所につなぐ。待機所にいる間は、別の枠で配信が始まっていないかを確かめ、始まっていたら移る
 * 2. liveChatMessages.list を、API が示す間隔と設定の間隔の長い方で呼び続ける。初回はそれまでの履歴
 * 3. チャットが終わったら、また配信を探す (LiveID 指定の時も、同じ ID で配信が再開するのを待つ)
 */
import axios from 'axios';
import electronlog from 'electron-log';
import { EventEmitter } from '../EventEmitter';
import { sleep } from '../util';
import type { YoutubeChatEvents } from './live-chat';
import type { CommentItem, ImageItem } from './parser';
import { unknownEmojiNames, parseChatEmojis, replaceEmojis } from './chatEmoji';
import { apiItemToComment, buildUrl, describeApiError, isFatalKeyError, parseApiError, pickLiveVideo, uploadsPlaylistId, type ApiChatResponse, type LiveVideo } from './dataApi';
const log = electronlog.scope('Youtube-api');

/** 配信を探し直す間隔。割り当てを使いすぎないよう、失敗が続くほど延ばす */
const SEARCH_RETRY_MIN_MS = 30 * 1000;
const SEARCH_RETRY_MAX_MS = 60 * 1000;
/** 待機所にいる間に、別の枠で配信が始まっていないかを確かめる間隔 (1 回 2 ユニット) */
const WAITING_ROOM_CHECK_MS = 30 * 1000;
/** つなぐまでの間に書かれたコメントを、履歴ではなく新着として出す範囲の上限 */
const FRESH_COMMENT_MAX_MS = 90 * 1000;
/** 割り当てを使い切った時に、次に試すまでの間隔 */
const QUOTA_RETRY_MS = 30 * 60 * 1000;
/** アップロード動画の再生リストから、配信中か調べる件数 (playlistItems.list・videos.list とも、50 件まで 1 ユニット) */
const RECENT_VIDEOS = 50;
/** チャットのページを見ても画像の分からなかったカスタム絵文字を、次に調べるまでの間隔 */
const EMOJI_MISS_RETRY_MS = 30 * 1000;
/** チャットのページを取れない時 (ボット確認など) に、次に取るまでの間隔。失敗が続くほど延ばす */
const EMOJI_ERROR_RETRY_MIN_MS = 60 * 1000;
const EMOJI_ERROR_RETRY_MAX_MS = 30 * 60 * 1000;
/** チャットのページを待つ時間。コメントの表示を待たせるので短くする */
const EMOJI_FETCH_TIMEOUT_MS = 5000;
/** ブラウザ以外からの要求と見なされると、チャットの情報の無いページが返るため、ブラウザの値を送る */
const EMOJI_FETCH_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** API の呼び出しの失敗 */
class ApiError extends Error {
  constructor(
    message: string,
    readonly reason?: string,
  ) {
    super(message);
  }
}

export class ApiLiveChat extends EventEmitter<YoutubeChatEvents> {
  public readonly channelId?: string;
  public liveId?: string;
  private liveChatId = '';
  private pageToken = '';
  private isFirst = true;
  /** 開始前の待機所につないでいて、別の枠で配信が始まることがある (チャンネル ID の時だけ) */
  private isWaitingRoom = false;
  private nextRoomCheckAt = 0;
  /** 今の枠がまだ選ばれていないことを、最後に確かめた時刻。これより後のコメントは、つなぐまでの間に書かれた新着とみなす */
  private lastSearchAt?: number;
  /** 初回の取得で、この時刻より後のコメントは新着として出す */
  private freshAfter = Infinity;
  private isStop = false;
  private retryDelayMs = SEARCH_RETRY_MIN_MS;
  private displayedId = new Set<string>();
  /** カスタム絵文字の名前と画像の組 (チャットのページから覚えたもの) */
  private readonly emojis = new Map<string, ImageItem>();
  /** ページを見ても画像の分からなかった絵文字の名前と、次に調べてよい時刻 */
  private readonly emojiRetryAt = new Map<string, number>();
  private emojiErrorDelayMs = EMOJI_ERROR_RETRY_MIN_MS;
  /** ページを取れなかった時に、次に取ってよい時刻 */
  private nextEmojiFetchAt = 0;
  /** 停止を待っている sleep を起こす */
  private wake?: () => void;

  constructor(
    options: ({ channelId: string } | { liveId: string }) & { apiKey: string },
    /** コメントを取る間隔 (ミリ秒)。API が示す間隔の方が長ければ、そちらに従う */
    private readonly intervalMs = 10000,
  ) {
    super();
    this.apiKey = options.apiKey;
    if ('liveId' in options) this.liveId = options.liveId;
    else this.channelId = options.channelId;
  }

  private readonly apiKey: string;

  public start() {
    this.isStop = false;
    this.isFirst = true;
    this.pageToken = '';
    this.liveChatId = '';
    this.retryDelayMs = SEARCH_RETRY_MIN_MS;
    this.displayedId.clear();
    this.lastSearchAt = undefined;
    void this.run();
  }

  public stop(reason?: string) {
    if (this.isStop) return;
    this.isStop = true;
    this.wake?.();
    if (this.liveChatId) this.emit('end', reason);
  }

  /** 止められるまで、配信を探してコメントを取り続ける */
  private async run() {
    while (!this.isStop) {
      try {
        if (!this.liveChatId) {
          const found = await this.findLive();
          if (this.isStop) return;
          if (!found) {
            this.lastSearchAt = Date.now();
            this.emit('error', new Error('Live stream not found'));
            await this.waitSearchRetry();
            continue;
          }
          this.connect(found);
        } else if (this.isWaitingRoom && Date.now() >= this.nextRoomCheckAt) {
          this.nextRoomCheckAt = Date.now() + WAITING_ROOM_CHECK_MS;
          const found = await this.findLive();
          if (this.isStop) return;
          if (found && found.videoId !== this.liveId) {
            this.connect(found);
          } else {
            this.lastSearchAt = Date.now();
            if (found?.started) this.isWaitingRoom = false;
          }
        }
        const waitMs = await this.fetchChat();
        await this.sleep(Math.max(waitMs, this.intervalMs));
      } catch (e) {
        if (this.isStop) return;
        const err = e instanceof ApiError ? e : new ApiError(e instanceof Error ? e.message : String(e));
        log.warn(`${err.reason ?? ''} ${err.message}`);
        if (isFatalKeyError(err.reason) || err.reason === 'badChannelId') {
          // API キー・チャンネル ID が使えない。再試行しても直らないので止める。直してもサーバーを起動し直すまで再開しないので、それも伝える
          this.isStop = true;
          this.emit('error', new Error(`${err.message}。直したら、サーバーを起動し直してください`));
          return;
        }
        this.emit('error', new Error(err.message));
        if (err.reason === 'quotaExceeded' || err.reason === 'dailyLimitExceeded') {
          await this.sleep(QUOTA_RETRY_MS);
        } else if (err.reason === 'liveChatEnded' || err.reason === 'liveChatNotFound' || err.reason === 'liveChatDisabled' || err.reason === 'forbidden') {
          // チャットが終わった・読めない。配信を探し直す
          this.liveChatId = '';
          this.lastSearchAt = undefined;
          await this.waitSearchRetry();
        } else {
          await this.waitSearchRetry();
        }
      }
    }
  }

  /** 見つけた枠のチャットにつなぐ */
  private connect(found: LiveVideo) {
    this.liveId = found.videoId;
    this.liveChatId = found.liveChatId;
    this.pageToken = '';
    this.isFirst = true;
    this.retryDelayMs = SEARCH_RETRY_MIN_MS;
    this.isWaitingRoom = !!this.channelId && !found.started;
    this.nextRoomCheckAt = Date.now() + WAITING_ROOM_CHECK_MS;
    this.freshAfter = this.lastSearchAt === undefined ? Infinity : Math.max(this.lastSearchAt, Date.now() - FRESH_COMMENT_MAX_MS);
    this.lastSearchAt = Date.now();
    log.info(`live chat found: videoId=${found.videoId} started=${found.started}`);
    this.emit('start', found.videoId);
  }

  /** コメントを取る枠 (配信中のもの、無ければ待機所) を探す。見つからなければ undefined */
  private async findLive(): Promise<LiveVideo | undefined> {
    let ids: string[];
    if (this.channelId) {
      const playlistId = uploadsPlaylistId(this.channelId);
      if (!playlistId) throw new ApiError(`チャンネル ID の形が正しくありません (UC で始まる 24 文字): ${this.channelId}`, 'badChannelId');
      const list = await this.get<{ items?: { contentDetails?: { videoId?: string } }[] }>('playlistItems', {
        part: 'contentDetails',
        playlistId,
        maxResults: RECENT_VIDEOS,
      });
      ids = (list.items ?? []).map((i) => i.contentDetails?.videoId).filter((v): v is string => !!v);
      if (ids.length === 0) return undefined;
    } else {
      ids = [this.liveId!];
    }
    const videos = await this.get<{ items?: Parameters<typeof pickLiveVideo>[0] }>('videos', { part: 'liveStreamingDetails', id: ids.join(',') });
    return pickLiveVideo(videos.items);
  }

  /** コメントを 1 回取る。次に取るまでに待つ時間 (ミリ秒) を返す */
  private async fetchChat(): Promise<number> {
    const res = await this.get<ApiChatResponse>('liveChat/messages', {
      liveChatId: this.liveChatId,
      part: 'snippet,authorDetails',
      maxResults: 200,
      profileImageSize: 64,
      pageToken: this.pageToken,
    });
    if (res.nextPageToken) this.pageToken = res.nextPageToken;

    const comments: CommentItem[] = [];
    for (const item of res.items ?? []) {
      if (item.snippet?.type === 'chatEndedEvent') continue;
      const comment = apiItemToComment(item);
      if (!comment || this.displayedId.has(comment.id)) continue;
      this.displayedId.add(comment.id);
      comments.push(comment);
    }
    await this.learnEmojis(comments);
    if (this.isStop) return 0;

    for (const comment of comments) {
      comment.message = comment.message.flatMap((m) => ('text' in m ? replaceEmojis(m.text, this.emojis) : [m]));
      // 初回はそれまでの履歴なので、ページから取得する時と同じく firstComment で出す (チャットウィンドウだけに出る)。
      // ただし、配信が始まってからつなぐまでの間に書かれたコメントは、新着として出す
      this.emit(this.isFirst && comment.timestamp <= this.freshAfter ? 'firstComment' : 'comment', comment);
    }
    this.isFirst = false;

    if (res.offlineAt) {
      // 配信が終わった。次の配信を探す
      log.info('live chat offline');
      this.liveChatId = '';
      this.lastSearchAt = undefined;
      this.emit('end', 'offline');
      return SEARCH_RETRY_MIN_MS;
    }
    return res.pollingIntervalMillis ?? 0;
  }

  /**
   * 画像の分からないカスタム絵文字があれば、チャットのページから名前と画像の組を覚える。
   * 届いたばかりのコメントはページの直近のコメントに入っているので、知らない絵文字が届いた時に取れば見つかる。
   * ページに載るのは直近の 70 件ほどで、流れの速い配信では 1 分もたたずに消えるため、届いたらすぐに取る
   * (覚えた絵文字では取らないので、取る回数は絵文字の種類の数くらいで収まる)。
   * API の割り当ては使わない。取れない時 (ボット確認など) は文字のまま出すだけで、コメントの取得は続ける
   */
  private async learnEmojis(comments: CommentItem[]) {
    const now = Date.now();
    if (now < this.nextEmojiFetchAt) return;
    const unknown = comments.flatMap((c) => c.message.flatMap((m) => ('text' in m ? unknownEmojiNames(m.text, this.emojis) : [])));
    if (!unknown.some((name) => now >= (this.emojiRetryAt.get(name) ?? 0))) return;

    try {
      const res = await axios.get<string>(`https://www.youtube.com/live_chat?is_popout=1&v=${this.liveId}`, {
        headers: { 'user-agent': EMOJI_FETCH_USER_AGENT },
        responseType: 'text',
        timeout: EMOJI_FETCH_TIMEOUT_MS,
      });
      const found = parseChatEmojis(res.data);
      if (!found) throw new Error('チャットの情報がありません');
      found.forEach((image, name) => this.emojis.set(name, image));
      for (const name of unknown) {
        if (this.emojis.has(name)) this.emojiRetryAt.delete(name);
        else this.emojiRetryAt.set(name, now + EMOJI_MISS_RETRY_MS);
      }
      this.emojiErrorDelayMs = EMOJI_ERROR_RETRY_MIN_MS;
      const missed = [...new Set(unknown)].filter((name) => !this.emojis.has(name));
      log.info(`custom emojis: found=${found.size} known=${this.emojis.size} missed=${missed.join(' ') || '-'}`);
    } catch (e) {
      this.nextEmojiFetchAt = now + this.emojiErrorDelayMs;
      this.emojiErrorDelayMs = Math.min(this.emojiErrorDelayMs * 2, EMOJI_ERROR_RETRY_MAX_MS);
      log.warn(`カスタム絵文字の画像を取れませんでした (文字のまま表示します): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async get<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
    if (this.isStop) throw new ApiError('stopped', 'stopped');
    const url = buildUrl(path, params, this.apiKey);
    // URL に API キーが入るので、ログには出さない
    log.debug(`GET ${path}`);
    try {
      return (await axios.get<T>(url, { timeout: 20000 })).data;
    } catch (e) {
      if (axios.isAxiosError(e)) {
        const parsed = parseApiError(e.response?.status, e.response?.data);
        throw new ApiError(e.response ? describeApiError(parsed) : `YouTube Data API につながりません: ${e.code ?? e.message}`, parsed.reason);
      }
      throw e;
    }
  }

  private async waitSearchRetry() {
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(delay * 2, SEARCH_RETRY_MAX_MS);
    await this.sleep(delay);
  }

  /** 待つ。stop() で途中で起きる */
  private sleep(ms: number) {
    if (this.isStop) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        if (this.wake === done) this.wake = undefined;
        resolve();
      };
      this.wake = done;
      void sleep(ms).then(done);
    });
  }
}
