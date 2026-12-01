/**
 * リモート操作 (Stream Deck など) に送るコメント。
 *
 * チャットウィンドウに出るコメントを、HTML を除いた文字にして直近の分を覚えておき、受け取り手に知らせる。
 * startServer.ts から呼ばれるため、startServer.ts を import しないこと (循環を避ける)。
 */
import { decodeNumericCharRefs, unescapeHtml } from '../util';
import type { RemoteComment, RemoteCommentPart } from './protocol';

/** 覚えておく件数 (MCP サーバーの get_recent_comments で取れる範囲) */
export const REMOTE_COMMENT_HISTORY = 200;
/** Stream Deck などが接続した時にまとめて送る件数 */
export const REMOTE_COMMENT_HISTORY_ON_CONNECT = 50;
/** 本文の最大文字数 */
const MAX_TEXT_LENGTH = 300;
/** 部品に分けて送るエモートの最大数 (多すぎるコメントは部品に分けず、text だけにする) */
const MAX_PART_IMAGES = 30;
/** 部品に分けて送る取得先 (エモート・絵文字の画像を、決まった置き場から出すもの) */
const PART_SOURCES: ReadonlySet<RemoteComment['from']> = new Set(['twitch', 'youtube']);

const attrOf = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(tag);
  return m ? decodeNumericCharRefs(unescapeHtml(m[1])) : undefined;
};

let nextId = 1;
let history: RemoteComment[] = [];
const listeners = new Set<(comments: RemoteComment[], reset: boolean) => void>();

/** HTML を文字だけにする。改行は空白、画像は alt の文字にする */
export const htmlToText = (html: string): string => {
  const text = html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<[^>]*>/g, '');
  return decodeNumericCharRefs(unescapeHtml(text)).replace(/\s+/g, ' ').trim();
};

/**
 * HTML の本文を、文字とエモート (画像) の部品に分ける。https の画像のある時だけ返し、無ければ undefined。
 * 文字の部品は htmlToText と同じ扱い (タグを除き、空白をまとめる) だが、部品の間の空白は残す
 */
export const htmlToParts = (html: string): RemoteCommentPart[] | undefined => {
  const parts: RemoteCommentPart[] = [];
  let images = 0;
  let textLength = 0;
  const pushText = (raw: string) => {
    const text = decodeNumericCharRefs(unescapeHtml(raw.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ''))).replace(/\s+/g, ' ');
    if (!text) return;
    textLength += text.length;
    const last = parts[parts.length - 1];
    if (last && 'text' in last) last.text += text;
    else parts.push({ text });
  };
  let rest = html;
  for (let m = /<img\b[^>]*>/i.exec(rest); m; m = /<img\b[^>]*>/i.exec(rest)) {
    pushText(rest.slice(0, m.index));
    const src = attrOf(m[0], 'src') ?? '';
    const alt = attrOf(m[0], 'alt') ?? '';
    if (/^https:\/\//i.test(src)) {
      parts.push({ image: src, alt });
      images++;
    } else {
      pushText(alt);
    }
    rest = rest.slice(m.index + m[0].length);
  }
  pushText(rest);
  // 先頭と末尾の空白は除く
  const first = parts[0];
  if (first && 'text' in first) first.text = first.text.trimStart();
  const last = parts[parts.length - 1];
  if (last && 'text' in last) last.text = last.text.trimEnd();
  const trimmed = parts.filter((p) => !('text' in p) || p.text);
  if (images === 0 || images > MAX_PART_IMAGES || textLength > MAX_TEXT_LENGTH) return undefined;
  return trimmed;
};

/** チャットウィンドウに出すコメントを、送る形にする */
export const toRemoteComment = (message: UserComment, id: number, time: number): RemoteComment => {
  const text = htmlToText(message.text ?? '');
  const parts = PART_SOURCES.has(message.from) && !message.isAA ? htmlToParts(message.text ?? '') : undefined;
  return {
    id,
    from: message.from,
    ...(message.number ? { number: String(message.number) } : {}),
    name: htmlToText(message.name ?? ''),
    text: text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text,
    ...(parts ? { parts } : {}),
    ...(message.isNg ? { ng: true } : {}),
    ...(message.isAA ? { aa: true } : {}),
    time,
  };
};

export const getRemoteCommentHistory = () => history.slice();

/** コメントの追加・リセットを購読する */
export const subscribeRemoteComments = (listener: (comments: RemoteComment[], reset: boolean) => void) => {
  listeners.add(listener);
};

/** チャットウィンドウに出したコメントを加える */
export const pushRemoteComments = (messages: UserComment[]) => {
  if (messages.length === 0) return;
  const now = Date.now();
  const comments = messages.map((m) => toRemoteComment(m, nextId++, now));
  history = [...history, ...comments].slice(-REMOTE_COMMENT_HISTORY);
  for (const listener of listeners) listener(comments, false);
};

/** コメントを消す (チャットウィンドウを消した時) */
export const clearRemoteComments = () => {
  history = [];
  for (const listener of listeners) listener([], true);
};
