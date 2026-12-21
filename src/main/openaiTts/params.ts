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

/**
 * エラーのレスポンス本文から、人が読む理由の文を取り出す。次の形を受け付け、どれでもなければ本文をそのまま返す。
 * - `{"error": {"message": "..."}}` (OpenAI・Irodori-TTS-Server)
 * - `{"error": "..."}`
 * - `{"detail": "..."}` / `{"detail": [{"msg": "..."}]}` (FastAPI)
 * - `{"message": "..."}`
 * Irodori-TTS-Server は message を引用符で囲んで返すことがある (`"\"Unknown voice=...\""`) ので、外側の引用符は外す
 */
export const extractErrorMessage = (body: string): string => {
  const text = body.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || typeof parsed !== 'object') return text;
  const o = parsed as Record<string, unknown>;
  const error = o.error;
  const detail = o.detail;
  const candidates: unknown[] = [
    error && typeof error === 'object' ? (error as Record<string, unknown>).message : error,
    Array.isArray(detail)
      ? detail
          .map((d) => (d && typeof d === 'object' ? (d as Record<string, unknown>).msg : d))
          .filter((m) => typeof m === 'string')
          .join(' / ')
      : detail,
    o.message,
  ];
  const message = candidates.find((c): c is string => typeof c === 'string' && c.trim() !== '');
  if (!message) return text;
  return message.trim().replace(/^"(.*)"$/s, '$1');
};

/**
 * 設定の URL から声の一覧のエンドポイントを作る (Irodori-TTS-Server の GET /v1/audio/voices)。
 * 音声合成のエンドポイントの末尾を /audio/voices に替えたもの。
 */
export const buildVoicesEndpoint = (url: string | undefined): string => buildSpeechEndpoint(url).replace(/\/audio\/speech$/, '/audio/voices');

/**
 * 設定の URL からモデルの一覧のエンドポイントを作る (GET /v1/models)。
 * irodori-cpu は声の一覧の API を持たず、モデルの一覧の各モデルに声 (voices) を載せている。
 */
export const buildModelsEndpoint = (url: string | undefined): string => buildSpeechEndpoint(url).replace(/\/audio\/speech$/, '/models');

/**
 * モデルの一覧のレスポンス (`{"data": [{"id": "...", "voices": [...]}]}`、irodori-cpu) から、使うモデルの声を取り出す。
 * - どのモデルも voices を持たない (OpenAI 本家などの普通のモデル一覧) 時は null
 * - voices はあるが使うモデルが無い時は、サーバーにあるモデル名を missingModel / models に入れて返す
 */
export const parseModelsVoices = (data: unknown, model: string): { voices: string[] } | { missingModel: string; models: string[] } | null => {
  const list = data && typeof data === 'object' ? (data as Record<string, unknown>).data : undefined;
  if (!Array.isArray(list)) return null;
  const entries = list.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && Array.isArray((m as Record<string, unknown>).voices));
  if (entries.length === 0) return null;
  const found = entries.find((m) => m.id === model);
  if (!found) return { missingModel: model, models: entries.map((m) => m.id).filter((id): id is string => typeof id === 'string') };
  return { voices: parseVoiceList(found.voices) };
};

/**
 * 声の一覧のレスポンスから声の ID を取り出す。サーバーごとの違いを吸収するため、次の形を受け付ける。
 * - `{"data": [{"id": "..."}]}` (Irodori-TTS-Server)
 * - `{"voices": [...]}`
 * - 配列そのもの
 * 要素は文字列か、id / voice_id / voice / name のいずれかを持つオブジェクト。重複は除き、並びは保つ
 */
export const parseVoiceList = (data: unknown): string[] => {
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? ((data as Record<string, unknown>).data ?? (data as Record<string, unknown>).voices) : undefined;
  if (!Array.isArray(list)) return [];
  const ids = list
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        const id = o.id ?? o.voice_id ?? o.voice ?? o.name;
        return typeof id === 'string' ? id : '';
      }
      return '';
    })
    .filter((id) => id !== '');
  return [...new Set(ids)];
};
