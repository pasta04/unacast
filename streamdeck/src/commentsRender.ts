/**
 * タッチスクリーンに出すコメント欄の絵 (SVG)。Stream Deck に依存しない純関数にしておく。
 *
 * コメント表示のダイヤルを並べて置くと、その数だけ横に広い 1 枚の絵を描き、ダイヤルごとに切り分けて出す。
 * チャット欄と同じく新しいコメントを下にして、収まる分だけ上に積む。
 */
import type { RemoteComment } from './protocol';

/** ダイヤル 1 つ分のタッチスクリーンの大きさ */
export const SEGMENT_WIDTH = 200;
export const SEGMENT_HEIGHT = 100;

/**
 * 選べる文字の大きさ (px)。行の高さは文字の約 1.45 倍で、1 枠に入る行数は
 * 12px: 5 行 / 14px: 4 行 / 16px: 4 行 / 20px: 3 行 / 24px: 2 行
 */
export const COMMENT_FONT_SIZES = [12, 14, 16, 20, 24] as const;
export const DEFAULT_COMMENT_FONT_SIZE = 16;

/** 設定の値 (ボタンの設定画面からは文字列で来る) を、選べる文字の大きさにする */
export const parseCommentFontSize = (value: unknown): number => {
  const n = Number(value);
  return (COMMENT_FONT_SIZES as readonly number[]).includes(n) ? n : DEFAULT_COMMENT_FONT_SIZE;
};

const lineHeightOf = (fontSize: number) => Math.round(fontSize * 1.45);
const linesOf = (fontSize: number) => Math.max(1, Math.floor((SEGMENT_HEIGHT - 4) / lineHeightOf(fontSize)));

/**
 * SVG に書く文字の大きさの倍率。
 * Stream Deck アプリは SVG の文字を、指定した大きさの約 0.8 倍で描く (px を 90dpi 基準で換算する描画エンジンの癖とみられる)。
 * 実機で測ると、16px のつもりの行が見積もりの約 0.8 倍の幅にしかならず、右の 2 割ほどを空けて折り返していた。
 * 折り返しの見積もりと行の高さは指定の大きさのまま計算し、SVG に書く時だけ 1.25 倍にして、描かれる大きさを合わせる
 */
const SVG_FONT_SCALE = 1.25;
const svgFontSize = (size: number) => Math.round(size * SVG_FONT_SCALE * 10) / 10;

/** 「N件前」の札の文字の大きさ (大きくするとコメントを隠すので、コメントの文字の大きさに関わらず同じ) */
const LABEL_FONT_SIZE = 13;
const PADDING_X = 6;

/** 取得先ごとの名前の色 */
const SOURCE_COLORS: Record<RemoteComment['from'], string> = {
  system: '#ffd54f',
  bbs: '#81c784',
  jpnkn: '#aed581',
  youtube: '#ff8a80',
  twitch: '#b39ddb',
  niconico: '#e0e0e0',
  twitcasting: '#4fc3f7',
  stt: '#ffb74d',
  external: '#90a4ae',
};
const TEXT_COLOR = '#ffffff';
const MUTED_COLOR = '#9e9e9e';

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** 1 文字の幅 (半角は全角の約半分として見積もる) */
const charWidth = (c: string, fontSize: number) => (/[ -ÿ｡-ﾟ]/.test(c) ? fontSize * 0.55 : fontSize);

type Run = { text: string; color: string };
type Line = Run[];

/** コメント 1 件を、名前 (取得先の色) と本文の文字の並びにする */
const commentRuns = (c: RemoteComment): Run[] => {
  const name = c.number ? `${c.number} ${c.name}` : c.name;
  const runs: Run[] = [];
  if (name) runs.push({ text: `${name} `, color: SOURCE_COLORS[c.from] ?? TEXT_COLOR });
  if (c.ng) runs.push({ text: '[NG] ', color: MUTED_COLOR });
  if (c.aa) runs.push({ text: '(AA)', color: MUTED_COLOR });
  else runs.push({ text: c.text, color: c.ng ? MUTED_COLOR : TEXT_COLOR });
  return runs;
};

/** 文字の並びを、幅に合わせて行に折り返す */
export const wrapRuns = (runs: Run[], width: number, fontSize: number = DEFAULT_COMMENT_FONT_SIZE): Line[] => {
  const lines: Line[] = [];
  let line: Line = [];
  let lineWidth = 0;
  for (const run of runs) {
    for (const c of run.text) {
      const w = charWidth(c, fontSize);
      if (lineWidth + w > width && line.length > 0) {
        lines.push(line);
        line = [];
        lineWidth = 0;
        // 行頭の空白は詰める
        if (c === ' ') continue;
      }
      const last = line[line.length - 1];
      if (last && last.color === run.color) last.text += c;
      else line.push({ text: c, color: run.color });
      lineWidth += w;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
};

export type CommentsCanvas = {
  comments: RemoteComment[];
  /** 何件さかのぼっているか (0 = 最新) */
  scrollBack: number;
  /** つながっていない時の表示 (つながっていれば undefined) */
  offlineText?: string;
  /** コメントの文字の大きさ (px)。省略時は DEFAULT_COMMENT_FONT_SIZE */
  fontSize?: number;
};

/** コメント欄全体の絵の中身 (幅 width、高さ SEGMENT_HEIGHT) */
export const commentsCanvasBody = (canvas: CommentsCanvas, width: number): string => {
  const fontSize = canvas.fontSize ?? DEFAULT_COMMENT_FONT_SIZE;
  const lineHeight = lineHeightOf(fontSize);
  const maxLines = linesOf(fontSize);
  const parts: string[] = [`<rect width="${width}" height="${SEGMENT_HEIGHT}" fill="#000000"/>`];
  // 「コメント待ち」「unacast 未接続」などの表示。コメントと同じ大きさにするが、
  // 1 枠 (並べた時は全体の幅) に収まらない時は収まる大きさまで小さくする
  const centerText = (text: string) => {
    const widthAt1px = [...text].reduce((sum, c) => sum + charWidth(c, 1), 0);
    const size = Math.min(fontSize, Math.floor((width - PADDING_X * 2) / widthAt1px));
    return `<text x="${width / 2}" y="${SEGMENT_HEIGHT / 2}" dominant-baseline="central" text-anchor="middle" font-family="sans-serif" font-size="${svgFontSize(size)}" fill="${MUTED_COLOR}">${escapeXml(text)}</text>`;
  };

  if (canvas.offlineText) return parts.concat(centerText(canvas.offlineText)).join('');
  const end = canvas.comments.length - canvas.scrollBack;
  if (end <= 0) return parts.concat(centerText('コメント待ち')).join('');

  // 新しいコメントから順に、収まる行数まで集める
  let lines: Line[] = [];
  for (let i = end - 1; i >= 0 && lines.length < maxLines; i--) {
    lines = [...wrapRuns(commentRuns(canvas.comments[i]), width - PADDING_X * 2, fontSize), ...lines];
  }
  lines = lines.slice(-maxLines);
  const top = (SEGMENT_HEIGHT - lineHeight * maxLines) / 2;
  lines.forEach((line, i) => {
    const tspans = line.map((run) => `<tspan fill="${run.color}">${escapeXml(run.text)}</tspan>`).join('');
    parts.push(
      `<text x="${PADDING_X}" y="${top + lineHeight * i + lineHeight / 2}" dominant-baseline="central" font-family="sans-serif" font-size="${svgFontSize(fontSize)}" xml:space="preserve">${tspans}</text>`,
    );
  });

  // さかのぼっている時は、右上に何件前かを出す
  if (canvas.scrollBack > 0) {
    const label = `↑${canvas.scrollBack}件前`;
    const w = [...label].reduce((sum, c) => sum + charWidth(c, LABEL_FONT_SIZE), 0) + 10;
    parts.push(
      `<rect x="${width - w - 2}" y="2" width="${w}" height="20" rx="4" fill="#1565c0"/>`,
      `<text x="${width - w / 2 - 2}" y="12" dominant-baseline="central" text-anchor="middle" font-family="sans-serif" font-size="${svgFontSize(LABEL_FONT_SIZE)}" fill="#ffffff">${escapeXml(label)}</text>`,
    );
  }
  return parts.join('');
};

/**
 * ダイヤル index 番目 (0 始まり、全 count 個) に出す部分の絵 (base64 の data URL)。
 * 全体の絵を描いて、その部分だけが見えるように viewBox をずらす
 */
export const commentsSegmentUrl = (canvas: CommentsCanvas, index: number, count: number): string => {
  const width = SEGMENT_WIDTH * count;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SEGMENT_WIDTH}" height="${SEGMENT_HEIGHT}" viewBox="${SEGMENT_WIDTH * index} 0 ${SEGMENT_WIDTH} ${SEGMENT_HEIGHT}">` +
    commentsCanvasBody(canvas, width) +
    '</svg>';
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
};
