/**
 * リモート操作 (Stream Deck など) に送るコメント。
 *
 * チャットウィンドウに出るコメントを、HTML を除いた文字にして直近の分を覚えておき、受け取り手に知らせる。
 * startServer.ts から呼ばれるため、startServer.ts を import しないこと (循環を避ける)。
 */
import { decodeNumericCharRefs, unescapeHtml } from '../util';
import type { RemoteComment } from './protocol';

/** 覚えておく件数 (接続した時にまとめて送る) */
export const REMOTE_COMMENT_HISTORY = 50;
/** 本文の最大文字数 */
const MAX_TEXT_LENGTH = 300;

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

/** チャットウィンドウに出すコメントを、送る形にする */
export const toRemoteComment = (message: UserComment, id: number, time: number): RemoteComment => {
  const text = htmlToText(message.text ?? '');
  return {
    id,
    from: message.from,
    ...(message.number ? { number: String(message.number) } : {}),
    name: htmlToText(message.name ?? ''),
    text: text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text,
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
