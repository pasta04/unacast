/**
 * YouTube Data API v3 (公式 API) でのコメント取得に使う、依存を持たない純関数。
 *
 * 利用者が自分の Google Cloud のプロジェクトで作った API キーを使う。
 * 呼び出しごとに割り当て (既定は 1 日 10,000 ユニット) を消費する:
 * - videos.list / playlistItems.list: 1 ユニット
 * - liveChatMessages.list: 5 ユニット
 */
import type { CommentItem } from './parser';

export const DATA_API_BASE = 'https://www.googleapis.com/youtube/v3';

/** 1 日の割り当ての既定値 (ユニット) */
export const DEFAULT_DAILY_QUOTA = 10000;
/** liveChatMessages.list 1 回の消費 (ユニット) */
export const LIVE_CHAT_LIST_COST = 5;

/**
 * コメントの取得間隔 (秒) から、1 日の既定の割り当てでコメントを取り続けられるおおよその時間 (時間) を返す。
 * 配信を探す呼び出し (1 ユニット) は少ないので数えない
 */
export const estimateHoursPerDay = (intervalSec: number, dailyQuota = DEFAULT_DAILY_QUOTA) => {
  const unitsPerHour = (3600 / intervalSec) * LIVE_CHAT_LIST_COST;
  return dailyQuota / unitsPerHour;
};

export const buildUrl = (path: string, params: Record<string, string | number | undefined>, apiKey: string) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') search.set(k, String(v));
  }
  search.set('key', apiKey);
  return `${DATA_API_BASE}/${path}?${search.toString()}`;
};

/** チャンネル ID (UC...) から、そのチャンネルのアップロード動画の再生リスト ID (UU...) を作る */
export const uploadsPlaylistId = (channelId: string) => (/^UC[\w-]{22}$/.test(channelId) ? `UU${channelId.slice(2)}` : undefined);

type VideoLiveDetails = {
  id?: string;
  liveStreamingDetails?: { scheduledStartTime?: string; actualStartTime?: string; actualEndTime?: string; activeLiveChatId?: string };
};

export type LiveVideo = { videoId: string; liveChatId: string; /** 配信が始まっているか (false なら開始前の待機所) */ started: boolean };

/**
 * videos.list の応答から、コメントを取る動画を選ぶ。
 * 配信中のもの (複数あれば最後に始まったもの) を優先し、無ければ、開始予定が今に一番近い待機所を選ぶ
 * (遠い先の日付で作ってあるフリーチャット用の枠より、次の配信の枠を選ぶため)
 */
export const pickLiveVideo = (items: VideoLiveDetails[] | undefined, now = Date.now()): LiveVideo | undefined => {
  const open = (items ?? []).filter((v) => v.id && v.liveStreamingDetails?.activeLiveChatId && !v.liveStreamingDetails.actualEndTime);
  const startedAt = (v: VideoLiveDetails) => v.liveStreamingDetails?.actualStartTime ?? '';
  const untilScheduled = (v: VideoLiveDetails) => {
    const scheduled = Date.parse(v.liveStreamingDetails?.scheduledStartTime ?? '');
    return Number.isNaN(scheduled) ? Number.MAX_VALUE : Math.abs(scheduled - now);
  };
  const started = open.filter(startedAt).sort((a, b) => startedAt(b).localeCompare(startedAt(a)));
  const waiting = open.filter((v) => !startedAt(v)).sort((a, b) => untilScheduled(a) - untilScheduled(b));
  const v = started[0] ?? waiting[0];
  return v ? { videoId: v.id!, liveChatId: v.liveStreamingDetails!.activeLiveChatId!, started: !!startedAt(v) } : undefined;
};

/** liveChatMessages.list の応答の 1 件 (使う項目だけ) */
export type ApiChatItem = {
  id: string;
  snippet: {
    type: string;
    displayMessage?: string;
    publishedAt?: string;
    textMessageDetails?: { messageText?: string };
    superChatDetails?: { amountDisplayString?: string; userComment?: string; tier?: number };
    superStickerDetails?: { amountDisplayString?: string; tier?: number; superStickerMetadata?: { altText?: string } };
    memberMilestoneChatDetails?: { userComment?: string };
  };
  authorDetails?: {
    channelId?: string;
    displayName?: string;
    profileImageUrl?: string;
    isChatOwner?: boolean;
  };
};

export type ApiChatResponse = {
  nextPageToken?: string;
  pollingIntervalMillis?: number;
  /** 配信が終わっている時だけある */
  offlineAt?: string;
  items?: ApiChatItem[];
};

/** コメントとして表示する種類 (ページから取得する時と同じく、通常・スーパーチャット・スーパーステッカー・メンバー加入) */
const SHOWN_TYPES = new Set(['textMessageEvent', 'superChatEvent', 'superStickerEvent', 'newSponsorEvent', 'memberMilestoneChatEvent']);

/**
 * liveChatMessages.list の 1 件を、ページから取得した時と同じ形 (CommentItem) にする。表示しない種類なら null。
 * 公式 API ではカスタム絵文字は画像ではなく、:名前: の文字で届く
 */
export const apiItemToComment = (item: ApiChatItem): CommentItem | null => {
  const s = item.snippet;
  if (!s || !SHOWN_TYPES.has(s.type)) return null;
  const a = item.authorDetails ?? {};
  const name = a.displayName ?? '';

  let text: string;
  switch (s.type) {
    case 'textMessageEvent':
      text = s.textMessageDetails?.messageText ?? s.displayMessage ?? '';
      break;
    case 'superChatEvent':
      text = s.superChatDetails?.userComment ?? '';
      break;
    case 'superStickerEvent':
      text = s.superStickerDetails?.superStickerMetadata?.altText ?? '';
      break;
    case 'memberMilestoneChatEvent':
      text = s.memberMilestoneChatDetails?.userComment ?? s.displayMessage ?? '';
      break;
    default:
      text = s.displayMessage ?? '';
  }

  const comment: CommentItem = {
    id: item.id,
    author: {
      name,
      thumbnail: a.profileImageUrl ? { url: a.profileImageUrl, alt: name, width: 64, height: 64 } : undefined,
      channelId: a.channelId ?? '',
    },
    message: text ? [{ text }] : [],
    membership: s.type === 'newSponsorEvent' || s.type === 'memberMilestoneChatEvent',
    isOwner: a.isChatOwner === true,
    timestamp: s.publishedAt ? Date.parse(s.publishedAt) : Date.now(),
  };
  const paid = s.superChatDetails ?? s.superStickerDetails;
  if (paid) comment.superchat = { amount: paid.amountDisplayString ?? '', color: 0 };
  return comment;
};

/** details の ErrorInfo の理由 (Google 共通) を、YouTube の理由の名前にそろえる */
const DETAIL_REASONS: Record<string, string> = {
  API_KEY_INVALID: 'keyInvalid',
  API_KEY_EXPIRED: 'keyExpired',
  SERVICE_DISABLED: 'accessNotConfigured',
  API_KEY_SERVICE_BLOCKED: 'keyServiceBlocked',
};

/**
 * API のエラー応答 ({ error: { code, message, errors: [{ reason }], details: [{ reason }] } }) から理由と文を取り出す。
 * API キーが不正な時は errors の理由が badRequest になり区別できないため、details の理由 (API_KEY_INVALID など) を優先する
 */
export const parseApiError = (status: number | undefined, body: unknown): { status?: number; reason?: string; message?: string } => {
  const error = (body as { error?: { message?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } } | undefined)?.error;
  const detail = error?.details?.map((d) => DETAIL_REASONS[d.reason ?? '']).find(Boolean);
  return { status, reason: detail ?? error?.errors?.[0]?.reason, message: error?.message };
};

/** API キーそのものが使えない (再試行しても直らない) エラーか */
export const isFatalKeyError = (reason: string | undefined) =>
  reason === 'keyInvalid' || reason === 'keyExpired' || reason === 'accessNotConfigured' || reason === 'keyServiceBlocked' || reason === 'ipRefererBlocked';

/** エラーの理由を、設定画面のステータスに出す文にする */
export const describeApiError = (e: { status?: number; reason?: string; message?: string }) => {
  switch (e.reason) {
    case 'quotaExceeded':
    case 'dailyLimitExceeded':
      return 'YouTube Data API の 1 日の割り当てを使い切りました (太平洋時間の 0 時に戻ります)。取得間隔を長くするか、ページから取得する方式に切り替えてください';
    case 'rateLimitExceeded':
      return 'YouTube Data API への要求が多すぎます。少し待ってから再試行します';
    case 'keyInvalid':
      return 'YouTube Data API の API キーが正しくありません。API キーを登録し直してください';
    case 'keyExpired':
      return 'YouTube Data API の API キーの期限が切れています。API キーを登録し直してください';
    case 'accessNotConfigured':
      return 'Google Cloud のプロジェクトで YouTube Data API v3 が有効になっていません。有効にしてください';
    case 'keyServiceBlocked':
      return 'API キーの「API の制限」で YouTube Data API v3 が許可されていません。API キーの設定で YouTube Data API v3 を選んでください';
    case 'ipRefererBlocked':
      return 'API キーの制限 (IP アドレス・リファラー) で断られました。API キーのアプリケーションの制限を「なし」にしてください';
    case 'liveChatEnded':
      return '配信のチャットが終了しました';
    case 'liveChatDisabled':
      return 'この配信ではチャットが無効です';
    case 'liveChatNotFound':
      return '配信のチャットが見つかりません';
    case 'forbidden':
      return 'このチャットを読む権限がありません (メンバー限定・非公開の配信など)';
    default:
      return `YouTube Data API のエラー (${e.status ?? '-'} ${e.reason ?? ''}) ${e.message ?? ''}`.trim();
  }
};
