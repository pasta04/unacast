/**
 * YouTube Data API では文字 (:_名前:) で届くカスタム絵文字を、画像に直すための純関数。
 *
 * 公式の API はカスタム絵文字の画像を返さない。一方、チャットのページ (https://www.youtube.com/live_chat?v=...) には
 * 直近のコメントが入っていて、使われた絵文字の名前と画像が載っているので、そこから名前と画像の組を集める。
 * 依存を持たない純関数にしておく (取得した HTML をそのまま渡して確認できるように)。
 */
import type { ImageItem, MessageItem } from './parser';

/** 絵文字の名前 (前後の : を含む) → 画像 */
export type EmojiMap = ReadonlyMap<string, ImageItem>;

/**
 * カスタム絵文字らしい名前。メンバーシップの絵文字は :_名前:、YouTube 共通の絵文字は :face-blue-smiling: のような形。
 * 時刻 (12:30:45) などを絵文字と間違えて、ページを取りに行かないようにするため、この形だけを見る
 */
const EMOJI_NAME = /:_[^\s:]+:|:[a-z]+(?:-[a-z0-9]+)+:/g;

/** チャットのページの HTML から、カスタム絵文字の名前と画像の組を集める。チャットの情報が無いページ (ボット確認など) なら undefined */
export const parseChatEmojis = (html: string): Map<string, ImageItem> | undefined => {
  const json = html.match(/ytInitialData"?\]?\s*=\s*(\{.+?\});?\s*<\/script>/s)?.[1];
  if (!json) return undefined;
  let data: { contents?: { liveChatRenderer?: unknown } };
  try {
    data = JSON.parse(json);
  } catch {
    return undefined;
  }
  const chat = data.contents?.liveChatRenderer;
  if (!chat) return undefined;

  const found = new Map<string, ImageItem>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const emoji = value as { isCustomEmoji?: boolean; shortcuts?: string[]; image?: { thumbnails?: Thumbnail[] } };
    if (emoji.isCustomEmoji === true && Array.isArray(emoji.shortcuts)) {
      const image = emoji.image?.thumbnails?.at(-1);
      if (image && /^https:\/\/[^\s"'<>]+$/.test(image.url)) {
        for (const name of emoji.shortcuts) found.set(name, { url: image.url, alt: name, width: image.width ?? 24, height: image.height ?? 24 });
      }
      return;
    }
    Object.values(value).forEach(walk);
  };
  walk(chat);
  return found;
};

/** 文の中の、画像の分からないカスタム絵文字の名前 */
export const unknownEmojiNames = (text: string, emojis: EmojiMap): string[] => (text.match(EMOJI_NAME) ?? []).filter((name) => !emojis.has(name));

/** 文の中の、画像の分かるカスタム絵文字を画像にする。分からないものは文字のまま残す */
export const replaceEmojis = (text: string, emojis: EmojiMap): MessageItem[] => {
  const items: MessageItem[] = [];
  let plain = '';
  let pos = 0;
  while (pos < text.length) {
    const end = text[pos] === ':' ? text.indexOf(':', pos + 1) : -1;
    const image = end > 0 ? emojis.get(text.slice(pos, end + 1)) : undefined;
    if (!image) {
      plain += text[pos];
      pos += 1;
      continue;
    }
    if (plain) items.push({ text: plain });
    plain = '';
    items.push(image);
    pos = end + 1;
  }
  if (plain) items.push({ text: plain });
  return items;
};
