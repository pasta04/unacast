/**
 * コメント表示に出すエモート (Twitch のエモート・YouTube の絵文字) の画像を取ってきて、覚えておく。
 *
 * Stream Deck アプリは SVG の <image> に URL を書いても取りに行かないが、data URL で埋め込めば描く
 * (実機で確認)。そこで、プラグインが画像を取ってきて data URL にして渡す。
 * 取りに行くのは Twitch・YouTube の画像の置き場だけ。取れるまでや取れなかった時は、表示側が名前の文字を出す。
 */
import streamDeck from '@elgato/streamdeck';

/** 取りに行ってよい置き場 (ホスト名) */
const ALLOWED_HOSTS = [/^static-cdn\.jtvnw\.net$/i, /(^|\.)ggpht\.com$/i, /(^|\.)googleusercontent\.com$/i];
/** Stream Deck アプリが描ける画像の種類 */
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/gif'];
/** 1 つの画像の大きさの上限 */
const MAX_BYTES = 64 * 1024;
/** 取りに行って待つ時間の上限 */
const TIMEOUT_MS = 5000;
/** 覚えておく数の上限 (超えたら古いものから忘れる) */
const MAX_ENTRIES = 300;

type Entry = { state: 'loading' } | { state: 'ok'; dataUrl: string } | { state: 'failed' };

const cache = new Map<string, Entry>();
const waiters = new Set<() => void>();

/**
 * 取りに行く URL。Twitch の動くエモート (v2 の default) は、止まった版 (static) にする
 * (Stream Deck アプリが GIF の動きを描けるか分からず、描けても最初の 1 コマになるため)
 */
export const fetchUrlOf = (url: string) => url.replace(/(\/emoticons\/v2\/[^/]+\/)default\//, '$1static/');

const isAllowed = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && ALLOWED_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
};

const remember = (url: string, entry: Entry) => {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
};

const load = async (url: string) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(fetchUrlOf(url), { signal: controller.signal });
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !ALLOWED_TYPES.includes(type)) throw new Error(`status ${res.status}, type ${type || '(none)'}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_BYTES) throw new Error(`too large (${body.length} bytes)`);
    remember(url, { state: 'ok', dataUrl: `data:${type};base64,${body.toString('base64')}` });
  } catch (e) {
    streamDeck.logger.warn(`emote image failed: ${url}: ${e instanceof Error ? e.message : String(e)}`);
    remember(url, { state: 'failed' });
  } finally {
    clearTimeout(timer);
    for (const waiter of waiters) waiter();
  }
};

/** 画像が取れた (または取れなかった) 時に呼ばれる関数を登録する */
export const onEmoteImageSettled = (listener: () => void) => {
  waiters.add(listener);
};

/**
 * エモートの画像の data URL。まだ取れていなければ取りに行き、undefined を返す
 * (取れたら onEmoteImageSettled の関数が呼ばれるので、描き直す)。取れなかった時や、許していない置き場も undefined
 */
export const emoteImage = (url: string): string | undefined => {
  const entry = cache.get(url);
  if (entry) return entry.state === 'ok' ? entry.dataUrl : undefined;
  if (!isAllowed(url)) {
    remember(url, { state: 'failed' });
    return undefined;
  }
  remember(url, { state: 'loading' });
  void load(url);
  return undefined;
};
