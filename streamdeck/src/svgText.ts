/**
 * Stream Deck アプリに渡す SVG の文字を、狙った大きさ・位置に描くための補正。
 * 実機 (Stream Deck アプリ 7.6 / Stream Deck +) で測った癖に合わせている。
 */

/**
 * SVG に書く文字の大きさの倍率。
 * Stream Deck アプリは SVG の文字を、指定した大きさの約 0.8 倍で描く (px を 90dpi 基準で換算する描画エンジンの癖とみられる)。
 * 幅の見積もりや行の高さは狙った大きさのまま計算し、SVG に書く時だけ 1.25 倍にする
 */
const SVG_FONT_SCALE = 1.25;

/** 狙った大きさ (px) で描かれるように、SVG の font-size に書く値 */
export const svgFontSize = (size: number) => Math.round(size * SVG_FONT_SCALE * 10) / 10;

/**
 * 文字の上下の中心を centerY に合わせる時の、ベースラインの y。
 * Stream Deck アプリは dominant-baseline="central" を無視してベースラインを y に置くため、自分で下げる。
 * 0.35 は、日本語のフォントで字の上下の中心がベースラインから上にある距離 (文字の大きさに対する割合) の目安
 */
export const baselineY = (centerY: number, size: number) => Math.round((centerY + size * 0.35) * 10) / 10;
