/**
 * ボタンの画像 (SVG) とダイヤルの表示内容を作る。Stream Deck に依存しない純関数にしておく (確認しやすいように)。
 */
import type { RemoteSource, RemoteSourceLevel, RemoteState } from './protocol';
import type { ConnectionState } from './client';

export const COLORS = {
  ok: '#2e7d32',
  error: '#c62828',
  idle: '#424242',
  on: '#1565c0',
  off: '#303030',
  warn: '#ef6c00',
  text: '#ffffff',
  subText: '#e0e0e0',
} as const;

export const SOURCE_LABELS: Record<RemoteSource, string> = {
  bbs: '掲示板',
  jpnkn: 'jpnkn',
  youtube: 'YouTube',
  twitch: 'Twitch',
  niconico: 'ニコ生',
  twitcasting: 'ツイキャス',
  stt: '音声認識',
};

export const CHAT_WINDOW_MODE_LABELS = {
  alwaysOnTop: '最前面',
  frameless: '枠なし透過',
  clickThrough: 'クリック透過',
} as const;
export type ChatWindowModeKey = keyof typeof CHAT_WINDOW_MODE_LABELS;

const LEVEL_COLORS: Record<RemoteSourceLevel, string> = { ok: '#66bb6a', error: '#ef5350', idle: '#9e9e9e' };

export type KeyImage = {
  /** 上の小さい文字 (機能名) */
  label: string;
  /** 中央の大きい文字 (状態) */
  main: string;
  /** 下の小さい文字 (補足) */
  sub?: string;
  background: string;
  /** 右上の丸 (接続状態) の色 */
  dot?: string;
};

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** 文字の幅を、全角を 2 として数える */
const textWidth = (s: string) => [...s].reduce((w, c) => w + (/[\u0000-ÿ]/.test(c) ? 1 : 2), 0);

/** 収まらない分を「…」にする (幅は全角を 2 として数える) */
export const truncate = (s: string, maxWidth: number) => {
  if (textWidth(s) <= maxWidth) return s;
  let out = '';
  for (const c of s) {
    if (textWidth(out + c) > maxWidth - 1) break;
    out += c;
  }
  return `${out}…`;
};

/** 幅に合わせて文字の大きさを決める */
const fontSizeFor = (s: string, base: number, maxWidth: number) => {
  const w = textWidth(s);
  return w <= maxWidth ? base : Math.max(14, Math.floor((base * maxWidth) / w));
};

/** ボタンの画像 (144x144 の SVG を data URL にしたもの) */
export const keyImageUrl = (img: KeyImage): string => {
  const main = truncate(img.main, 14);
  const sub = img.sub ? truncate(img.sub, 16) : '';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">',
    `<rect width="144" height="144" rx="16" fill="${img.background}"/>`,
    img.dot ? `<circle cx="124" cy="20" r="10" fill="${img.dot}" stroke="#000" stroke-opacity="0.3" stroke-width="2"/>` : '',
    `<text x="72" y="36" font-family="sans-serif" font-size="${fontSizeFor(img.label, 20, 10)}" fill="${COLORS.subText}" text-anchor="middle">${escapeXml(truncate(img.label, 12))}</text>`,
    `<text x="72" y="${sub ? 84 : 92}" font-family="sans-serif" font-weight="bold" font-size="${fontSizeFor(main, 32, 7)}" fill="${COLORS.text}" text-anchor="middle">${escapeXml(main)}</text>`,
    sub ? `<text x="72" y="122" font-family="sans-serif" font-size="${fontSizeFor(sub, 18, 13)}" fill="${COLORS.subText}" text-anchor="middle">${escapeXml(sub)}</text>` : '',
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
};

/** unacast につながっていない時のボタン */
export const disconnectedKey = (label: string, connection: ConnectionState): KeyImage => ({
  label,
  main: connection === 'incompatible' ? '要更新' : '未接続',
  sub: connection === 'incompatible' ? 'unacast と版が違う' : 'unacast',
  background: COLORS.idle,
});

/** サーバー起動・停止ボタン */
export const serverKey = (state: RemoteState): KeyImage =>
  state.server.running
    ? {
        label: 'サーバー',
        main: '起動中',
        sub: state.server.displayClients > 0 ? `配信画面 ${state.server.displayClients}` : '長押しで停止',
        background: COLORS.ok,
      }
    : { label: 'サーバー', main: '停止中', sub: state.server.canStart ? '押して起動' : '起動できません', background: COLORS.idle };

/** 読み上げ中断ボタン */
export const speechKey = (state: RemoteState): KeyImage =>
  state.speech.active ? { label: '読み上げ', main: '中断', sub: '読み上げ中', background: COLORS.error } : { label: '読み上げ', main: '待機中', background: COLORS.idle };

/** チャットウィンドウの表示モードのボタン */
export const chatWindowKey = (state: RemoteState, mode: ChatWindowModeKey): KeyImage => {
  const on = state.chatWindow[mode];
  return { label: CHAT_WINDOW_MODE_LABELS[mode], main: on ? 'ON' : 'OFF', sub: 'チャット', background: on ? COLORS.on : COLORS.off };
};

/** 取得先のボタン (接続状態と、配信画面に表示するか) */
export const sourceKey = (state: RemoteState, source: RemoteSource): KeyImage => {
  const s = state.sources[source];
  const label = SOURCE_LABELS[source];
  if (!s.configured) return { label, main: '未設定', background: COLORS.idle, dot: LEVEL_COLORS.idle };
  return {
    label,
    main: s.broadcast ? '表示中' : '非表示',
    sub: s.message,
    background: s.broadcast ? (s.level === 'error' ? COLORS.error : COLORS.off) : COLORS.warn,
    dot: LEVEL_COLORS[s.level],
  };
};

/** ダイヤルの表示 ($B1 レイアウト: タイトル・値・バー) */
export type DialFeedback = {
  title: string;
  value: string;
  indicator: { value: number; bar_fill_c?: string };
};

export type VolumeTarget = 'speech' | 'se';

/** 音量ダイヤルの値の範囲 */
export const VOLUME_RANGE: Record<VolumeTarget, { min: number; max: number }> = {
  // 読み上げ音量の -1 は「棒読みちゃん側の設定に従う」
  speech: { min: -1, max: 100 },
  se: { min: 0, max: 100 },
};

export const volumeOf = (state: RemoteState, target: VolumeTarget) => (target === 'speech' ? state.speech.volume : state.se.volume);

/** 音量ダイヤル。value を渡すとその値で表示する (回している最中の値) */
export const volumeFeedback = (state: RemoteState, target: VolumeTarget, value = volumeOf(state, target)): DialFeedback => {
  if (target === 'speech') {
    return { title: '読み上げ音量', value: value < 0 ? '既定' : String(value), indicator: { value: Math.max(0, value) } };
  }
  return {
    title: '着信音量',
    value: state.se.enabled ? String(value) : `${value} OFF`,
    indicator: { value, bar_fill_c: state.se.enabled ? undefined : '#757575' },
  };
};

/** スレ状況ダイヤル (タイトル・レス数・上限までのバー) */
export const threadFeedback = (state: RemoteState): DialFeedback => {
  const { title, resNumber, limit } = state.thread;
  const ratio = limit > 0 ? Math.min(1, resNumber / limit) : 0;
  return {
    title: title ? truncate(title, 20) : 'スレ未読み込み',
    value: resNumber > 0 ? `${resNumber}/${limit}` : '-',
    indicator: { value: Math.round(ratio * 100), bar_fill_c: ratio >= 0.9 ? COLORS.error : ratio >= 0.8 ? COLORS.warn : undefined },
  };
};

export const disconnectedFeedback = (title: string, connection: ConnectionState): DialFeedback => ({
  title,
  value: connection === 'incompatible' ? '要更新' : '未接続',
  indicator: { value: 0 },
});
