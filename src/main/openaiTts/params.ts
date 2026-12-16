/**
 * OpenAI 互換 TTS のリクエストを組み立てる部品 (設定画面からも使うので、Node やライブラリに依らない)。
 */

/** 接続先 URL が空の時に使う既定値 (Irodori-TTS-Server の既定ポート) */
export const DEFAULT_OPENAI_TTS_URL = 'http://127.0.0.1:8088';
/** モデル名が空の時に使う既定値 (Irodori-TTS-Server の既定のモデル名) */
export const DEFAULT_OPENAI_TTS_MODEL = 'irodori-tts';

export type OpenAiTtsConfig = (typeof globalThis)['config']['openaiTts'];

/**
 * 設定の URL から音声合成のエンドポイントを作る。
 * - `http://host:8088` → `http://host:8088/v1/audio/speech`
 * - `http://host:8088/v1` → `http://host:8088/v1/audio/speech`
 * - `.../audio/speech` で終わっていればそのまま
 */
export const buildSpeechEndpoint = (url: string | undefined): string => {
  const base = (url?.trim() || DEFAULT_OPENAI_TTS_URL).replace(/\/+$/, '');
  if (/\/audio\/speech$/.test(base)) return base;
  if (/\/v1$/.test(base)) return `${base}/audio/speech`;
  return `${base}/v1/audio/speech`;
};

/**
 * 追加パラメータ (JSON 文字列) を読む。空ならなし。
 * JSON のオブジェクトでない時は error に理由を入れて返す (設定画面の検証にも使う)。
 */
export const parseExtraParams = (raw: string | undefined): { params: Record<string, unknown>; error: string } => {
  const text = raw?.trim() ?? '';
  if (!text) return { params: {}, error: '' };
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { params: {}, error: 'JSON のオブジェクト ({ ... }) で書いてください' };
    }
    return { params: parsed as Record<string, unknown>, error: '' };
  } catch (e) {
    return { params: {}, error: `JSON として読めません: ${(e as Error).message}` };
  }
};

/** リクエストボディを作る。追加パラメータは後から重ねるので、model や voice も上書きできる */
export const buildSpeechRequestBody = (cfg: OpenAiTtsConfig, input: string): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    model: cfg.model?.trim() || DEFAULT_OPENAI_TTS_MODEL,
    input,
    response_format: 'wav',
  };
  if (cfg.voice?.trim()) body.voice = cfg.voice.trim();
  if (typeof cfg.speed === 'number' && cfg.speed !== 1) body.speed = cfg.speed;
  return { ...body, ...parseExtraParams(cfg.extraParams).params };
};
