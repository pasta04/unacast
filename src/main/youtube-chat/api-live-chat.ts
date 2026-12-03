/**
 * YouTube Data API v3 (公式 API) でライブチャットを取得する。
 *
 * ページから取得する LiveChat と同じイベントを出すので、呼び出し側は取得方法を意識しなくてよい。
 * 公式 API なのでボット確認は起きないが、呼び出しごとに API キーの割り当てを消費する (dataApi.ts)。
 *
 * 1. 配信を探す: LiveID なら videos.list、チャンネル ID ならアップロード動画の再生リストの新しい順に videos.list で配信中のものを探す
 *    (search.list は 100 ユニットかかるため使わない)。見つからなければ間隔を空けて探し直す
 * 2. liveChatMessages.list を、API が示す間隔と設定の間隔の長い方で呼び続ける。初回はそれまでの履歴
 * 3. チャットが終わったら、また配信を探す (LiveID 指定の時も、同じ ID で配信が再開するのを待つ)
 */
import axios from 'axios';
import electronlog from 'electron-log';
import { EventEmitter } from '../EventEmitter';
import { sleep } from '../util';
import type { YoutubeChatEvents } from './live-chat';
import { apiItemToComment, buildUrl, describeApiError, isFatalKeyError, parseApiError, pickLiveVideo, uploadsPlaylistId, type ApiChatResponse } from './dataApi';
const log = electronlog.scope('Youtube-api');

/** 配信を探し直す間隔。割り当てを使いすぎないよう、失敗が続くほど延ばす */
const SEARCH_RETRY_MIN_MS = 30 * 1000;
const SEARCH_RETRY_MAX_MS = 5 * 60 * 1000;
/** 割り当てを使い切った時に、次に試すまでの間隔 */
const QUOTA_RETRY_MS = 30 * 60 * 1000;
/** アップロード動画の再生リストから、配信中か調べる件数 (videos.list は 1 回 1 ユニットで 50 件まで) */
const RECENT_VIDEOS = 10;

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
  private isStop = false;
  private retryDelayMs = SEARCH_RETRY_MIN_MS;
  private displayedId = new Set<string>();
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
            this.emit('error', new Error('Live stream not found'));
            await this.waitSearchRetry();
            continue;
          }
          this.liveId = found.videoId;
          this.liveChatId = found.liveChatId;
          this.pageToken = '';
          this.isFirst = true;
          this.retryDelayMs = SEARCH_RETRY_MIN_MS;
          log.info(`live chat found: videoId=${found.videoId}`);
          this.emit('start', found.videoId);
        }
        const waitMs = await this.fetchChat();
        await this.sleep(Math.max(waitMs, this.intervalMs));
      } catch (e) {
        if (this.isStop) return;
        const err = e instanceof ApiError ? e : new ApiError(e instanceof Error ? e.message : String(e));
        log.warn(`${err.reason ?? ''} ${err.message}`);
        this.emit('error', new Error(err.message));
        if (isFatalKeyError(err.reason) || err.reason === 'badChannelId') {
          // API キー・チャンネル ID が使えない。再試行しても直らないので止める
          this.isStop = true;
          return;
        }
        if (err.reason === 'quotaExceeded' || err.reason === 'dailyLimitExceeded') {
          await this.sleep(QUOTA_RETRY_MS);
        } else if (err.reason === 'liveChatEnded' || err.reason === 'liveChatNotFound' || err.reason === 'liveChatDisabled' || err.reason === 'forbidden') {
          // チャットが終わった・読めない。配信を探し直す
          this.liveChatId = '';
          await this.waitSearchRetry();
        } else {
          await this.waitSearchRetry();
        }
      }
    }
  }

  /** 配信中のチャットを探す。見つからなければ undefined */
  private async findLive(): Promise<{ videoId: string; liveChatId: string } | undefined> {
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

    for (const item of res.items ?? []) {
      if (item.snippet?.type === 'chatEndedEvent') continue;
      const comment = apiItemToComment(item);
      if (!comment || this.displayedId.has(comment.id)) continue;
      this.displayedId.add(comment.id);
      // 初回はそれまでの履歴なので、ページから取得する時と同じく firstComment で出す (チャットウィンドウだけに出る)
      this.emit(this.isFirst ? 'firstComment' : 'comment', comment);
    }
    this.isFirst = false;

    if (res.offlineAt) {
      // 配信が終わった。次の配信を探す
      log.info('live chat offline');
      this.liveChatId = '';
      this.emit('end', 'offline');
      return SEARCH_RETRY_MIN_MS;
    }
    return res.pollingIntervalMillis ?? 0;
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
