import fs from 'fs';
export const readWavFiles = (path: string): Promise<string[]> => {
  return new Promise((resolve, reject) => {
    fs.readdir(path, (err, files) => {
      if (err) reject(err);
      const fileList = files.filter((file) => {
        return isExistFile(path + '/' + file) && /.*\.wav$/.test(file); //絞り込み
      });
      resolve(fileList);
    });
  });
};

const isExistFile = (file: string) => {
  try {
    fs.statSync(file).isFile();
    return true;
  } catch (err: any) {
    if (err.code === 'ENOENT') return false;
  }
};

export const sleep = (msec: number) => new Promise((resolve) => setTimeout(resolve, msec));

export const escapeHtml = (string: string): string => {
  if (typeof string !== 'string') {
    return string;
  }
  return string.replace(/[&'`"<>]/g, (match) => {
    return (
      {
        '&': '&amp;',
        "'": '&#x27;',
        '`': '&#x60;',
        '"': '&quot;',
        '<': '&lt;',
        '>': '&gt;',
      } as any
    )[match];
  });
};

export const unescapeHtml = (str: string) => {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#x60;/g, '`')
    .replace(/&#044;/g, ',')
    .replace(/&amp;/g, '&');
};

const safeFromCodePoint = (codePoint: number, fallback: string): string => {
  if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return fallback;
  }
};

/**
 * 数値文字参照 (&#10084; / &#x2764; など) を実際の文字に復号する。
 * Shift_JIS 等で表せない文字 (絵文字など) を掲示板がこの形式で dat に保存するため、
 * プレーンテキスト化や読み上げの前に通す。HTML として描画する経路 (チャット窓・配信画面)
 * はブラウザが復号するので不要。
 * unescapeHtml より先に呼ぶこと (&amp;#123; のような「参照の字面」を壊さないため)。
 */
export const decodeNumericCharRefs = (str: string): string => {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => safeFromCodePoint(parseInt(hex, 16), match))
    .replace(/&#(\d+);/g, (match, dec) => safeFromCodePoint(Number(dec), match));
};

/**
 * Unicode 絵文字にマッチするパターン。
 * Extended_Pictographic (絵文字全般) + 異体字セレクタ + ZWJ + 肌色修飾 + 国旗 + キーキャップ結合。
 * tsconfig の target (ES2015) では正規表現リテラルに \p{...} を書けないため RegExp で構築する。
 */
// eslint-disable-next-line no-misleading-character-class -- ZWJ・修飾子等の構成文字を個別に除去する意図のため問題ない
const EMOJI_PATTERN = new RegExp('[\\p{Extended_Pictographic}\\u{FE0F}\\u{200D}\\u{1F3FB}-\\u{1F3FF}\\u{1F1E6}-\\u{1F1FF}\\u{20E3}]', 'gu');

/** Unicode 絵文字を除去する (読み上げエンジンに絵文字を渡さないため) */
export const removeEmoji = (text: string): string => text.replace(EMOJI_PATTERN, '');

export const convertUrltoImgTagSrc = (imgUrl: string) => {
  // return imgUrl.match(/.+\.(jpg|png|gif)$/) ? imgUrl : `data:image/png;base64,${imgUrl}`;
  return imgUrl;
};

/**
 * 掲示板スレURLの正規化。
 *
 * ブラウザのスレ一覧からスレを開くと、URL末尾にレス範囲の表記が付くことがある:
 *   .../read.cgi/carbonara/1558097910/l50    (最新50レス)
 *   .../read.cgi/carbonara/1558097910/127n-  (レス127以降)
 *   .../read.cgi/carbonara/1558097910/2-100  (範囲指定)
 * これらはコメントビューアの読み込みURLとしては不要なので、スレキー
 * (read.cgi 後の9〜10桁の数値セグメント) までに切り詰めて
 * 「.../read.cgi/{板}/{スレキー}/」の形へ補正する。個別表記の列挙ではなく
 * スレキー以降を一括で除去するため、上記以外の表記にも耐える。
 *
 * read.cgi 形式でないURL (板URL等) は、前後空白と ?/# 以降の除去のみ行う。
 */
export const normalizeThreadUrl = (rawUrl: string): string => {
  const url = rawUrl.trim().replace(/[?#].*$/, '');
  const matched = url.match(/^(https?:\/\/[^/]+\/.*?read\.cgi\/.+?\/\d{9,10})(?:\/.*)?$/);
  if (matched) {
    return `${matched[1]}/`;
  }
  return url;
};

export const judgeAaMessage = (messageList: UserComment[]) => {
  return messageList.map((message) => {
    let isAA = false;
    if (config.aamode.enable) {
      // 長さは、エモートや絵文字の画像タグ (<img ...>) を 1 文字として数える。
      // タグのまま数えると、エモート 1 つが 100 文字ほどになり、エモートを並べただけのコメントが AA になってしまう。
      // 改行タグなど、ほかの書き方の数え方は今まで通り (掲示板の AA の判定を変えないため)
      const length = message.text.replace(/<img\b[^>]*>/gi, '□').length;
      if (config.aamode.condition.length <= length) isAA = true;
      for (const word of config.aamode.condition.words) {
        if (message.text.includes(word)) isAA = true;
      }
    }

    return {
      ...message,
      isAA,
    };
  });
};

/** 日本語のテキストか */
export const isNihongo = (message: string) => {
  const reg = new RegExp('.*[ぁ-んァ-ヶ亜-熙ａ-ｚＡ-Ｚ]+.*');

  return reg.test(message);
};
