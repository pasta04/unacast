/**
 * タッチスクリーンに出すコメント欄の絵 (SVG)。Stream Deck に依存しない純関数にしておく。
 *
 * コメント表示のダイヤルを並べて置くと、その数だけ横に広い 1 枚の絵を描き、ダイヤルごとに切り分けて出す。
 * チャットウィンドウと同じ表示順 (unacast の設定) で、最新のコメントを下か上に出し、収まる分だけ並べる。
 */
import type { RemoteComment } from './protocol';
import { baselineY, svgFontSize } from './svgText';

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

/** 文字の並び、またはエモートの画像 (image は描ける data URL) */
type Run = { text: string; color: string } | { image: string };
type Line = Run[];

/** エモートの画像の一辺 (文字の大きさに合わせる) */
const imageSizeOf = (fontSize: number) => Math.round(fontSize * 1.2);
/** 文字の並びの幅の見積もり */
const textWidth = (text: string, fontSize: number) => [...text].reduce((sum, c) => sum + charWidth(c, fontSize), 0);

/**
 * コメント 1 件を、名前 (取得先の色) と本文の並びにする。
 * エモートは imageOf で画像が取れれば画像に、取れなければ名前の文字にする
 */
const commentRuns = (c: RemoteComment, imageOf?: (url: string) => string | undefined): Run[] => {
  const name = c.number ? `${c.number} ${c.name}` : c.name;
  const runs: Run[] = [];
  if (name) runs.push({ text: `${name} `, color: SOURCE_COLORS[c.from] ?? TEXT_COLOR });
  if (c.ng) runs.push({ text: '[NG] ', color: MUTED_COLOR });
  const color = c.ng ? MUTED_COLOR : TEXT_COLOR;
  if (c.aa) runs.push({ text: '(AA)', color: MUTED_COLOR });
  else if (c.parts && imageOf) {
    for (const part of c.parts) {
      if ('text' in part) runs.push({ text: part.text, color });
      else {
        const image = imageOf(part.image);
        runs.push(image ? { image } : { text: part.alt, color });
      }
    }
  } else runs.push({ text: c.text, color });
  return runs;
};

/** 文字の並びを、幅に合わせて行に折り返す。画像は 1 つのまとまりとして扱い、途中で切らない */
export const wrapRuns = (runs: Run[], width: number, fontSize: number = DEFAULT_COMMENT_FONT_SIZE): Line[] => {
  const lines: Line[] = [];
  let line: Line = [];
  let lineWidth = 0;
  for (const run of runs) {
    if ('image' in run) {
      const w = imageSizeOf(fontSize);
      if (lineWidth + w > width && line.length > 0) {
        lines.push(line);
        line = [];
        lineWidth = 0;
      }
      line.push(run);
      lineWidth += w;
      continue;
    }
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
      if (last && 'text' in last && last.color === run.color) last.text += c;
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
  /** 最新のコメントを上に出すか (unacast の表示順の設定)。false なら最新が下 */
  newestOnTop?: boolean;
  /** エモートの画像 (描ける data URL) を返す。まだ取れていない・取れない時は undefined (名前の文字を出す) */
  imageOf?: (url: string) => string | undefined;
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
    return `<text x="${width / 2}" y="${baselineY(SEGMENT_HEIGHT / 2, size)}" text-anchor="middle" font-family="sans-serif" font-size="${svgFontSize(size)}" fill="${MUTED_COLOR}">${escapeXml(text)}</text>`;
  };

  if (canvas.offlineText) return parts.concat(centerText(canvas.offlineText)).join('');
  const end = canvas.comments.length - canvas.scrollBack;
  if (end <= 0) return parts.concat(centerText('コメント待ち')).join('');

  // 新しいコメントから順に、収まる行数まで集める (comments は古い順)
  let lines: Line[] = [];
  for (let i = end - 1; i >= 0 && lines.length < maxLines; i--) {
    const wrapped = wrapRuns(commentRuns(canvas.comments[i], canvas.imageOf), width - PADDING_X * 2, fontSize);
    // 最新が上なら新しいコメントを上から並べ、最新が下なら新しいコメントを下から積む。1 件の中の行の順はそのまま
    lines = canvas.newestOnTop ? [...lines, ...wrapped] : [...wrapped, ...lines];
  }
  // 収まらない分は、最新から遠い側 (最新が上なら下、最新が下なら上) を切る
  lines = canvas.newestOnTop ? lines.slice(0, maxLines) : lines.slice(-maxLines);
  const top = (SEGMENT_HEIGHT - lineHeight * maxLines) / 2;
  lines.forEach((line, i) => {
    const centerY = top + lineHeight * i + lineHeight / 2;
    const textAttrs = `y="${baselineY(centerY, fontSize)}" font-family="sans-serif" font-size="${svgFontSize(fontSize)}" xml:space="preserve"`;
    if (!line.some((run) => 'image' in run)) {
      // 画像の無い行は 1 つの <text> にまとめ、文字の並びは描く側に任せる (見積もりの誤差が溜まらない)
      const tspans = line.map((run) => ('text' in run ? `<tspan fill="${run.color}">${escapeXml(run.text)}</tspan>` : '')).join('');
      parts.push(`<text x="${PADDING_X}" ${textAttrs}>${tspans}</text>`);
      return;
    }
    // 画像のある行は、見積もった幅で左から順に置く
    let x = PADDING_X;
    for (const run of line) {
      if ('image' in run) {
        const size = imageSizeOf(fontSize);
        parts.push(`<image x="${x}" y="${Math.round((centerY - size / 2) * 10) / 10}" width="${size}" height="${size}" xlink:href="${run.image}" href="${run.image}"/>`);
        x += size;
      } else {
        parts.push(`<text x="${Math.round(x * 10) / 10}" ${textAttrs} fill="${run.color}">${escapeXml(run.text)}</text>`);
        x += textWidth(run.text, fontSize);
      }
    }
  });

  // さかのぼっている時は、何件前かを出す。読んでいる側 (新しい側) を隠さないよう、最新から遠い側の右端に置く。
  // 矢印は、さかのぼった向き (最新が下なら上へ、最新が上なら下へ)
  if (canvas.scrollBack > 0) {
    const label = `${canvas.newestOnTop ? '↓' : '↑'}${canvas.scrollBack}件前`;
    const w = [...label].reduce((sum, c) => sum + charWidth(c, LABEL_FONT_SIZE), 0) + 10;
    const boxY = canvas.newestOnTop ? SEGMENT_HEIGHT - 22 : 2;
    parts.push(
      `<rect x="${width - w - 2}" y="${boxY}" width="${w}" height="20" rx="4" fill="#1565c0"/>`,
      `<text x="${width - w / 2 - 2}" y="${baselineY(boxY + 10, LABEL_FONT_SIZE)}" text-anchor="middle" font-family="sans-serif" font-size="${svgFontSize(LABEL_FONT_SIZE)}" fill="#ffffff">${escapeXml(label)}</text>`,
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
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${SEGMENT_WIDTH}" height="${SEGMENT_HEIGHT}" viewBox="${SEGMENT_WIDTH * index} 0 ${SEGMENT_WIDTH} ${SEGMENT_HEIGHT}">` +
    commentsCanvasBody(canvas, width) +
    '</svg>';
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
};
