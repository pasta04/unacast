import axios from 'axios';
import log from 'electron-log';
import {
  buildModelsEndpoint,
  buildSpeechEndpoint,
  buildSpeechRequestBody,
  buildVoicesEndpoint,
  DEFAULT_OPENAI_TTS_MODEL,
  extractErrorMessage,
  parseExtraParams,
  parseModelsVoices,
  parseVoiceList,
  type OpenAiTtsConfig,
} from './params';

/**
 * OpenAI 互換 TTS API (POST /v1/audio/speech) の読み子。
 * Irodori-TTS-Server (既定 http://127.0.0.1:8088) や irodori-cpu (既定 http://127.0.0.1:8080) などの OpenAI 互換サーバーにつなぐ。
 */

class OpenAiTtsClient {
  /** 合成中のリクエスト。中断時に打ち切る */
  private controllers = new Set<AbortController>();

  /** 音声を合成して音声データを返す (再生はしない)。失敗した時は理由を返す (中断は canceled) */
  async request(cfg: OpenAiTtsConfig, text: string): Promise<{ ok: true; audio: Uint8Array } | { ok: false; canceled: boolean; message: string }> {
    const endpoint = buildSpeechEndpoint(cfg.url);
    const extra = parseExtraParams(cfg.extraParams);
    if (extra.error) return { ok: false, canceled: false, message: `追加パラメータが不正です: ${extra.error}` };
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const res = await axios.post<ArrayBuffer>(endpoint, buildSpeechRequestBody(cfg, text), {
        responseType: 'arraybuffer',
        timeout: 120 * 1000,
        proxy: false,
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
      });
      return { ok: true, audio: new Uint8Array(res.data) };
    } catch (e) {
      if (axios.isCancel(e)) return { ok: false, canceled: true, message: '中断しました' };
      let detail = String(e);
      if (axios.isAxiosError(e)) {
        if (e.response) {
          // エラー本文 (JSON) は arraybuffer で届くので文字列に戻し、理由の文だけを取り出す
          const body = e.response.data ? extractErrorMessage(Buffer.from(e.response.data as ArrayBuffer).toString('utf-8')).slice(0, 300) : '';
          detail = `HTTP ${e.response.status} ${body}`.trim();
        } else {
          detail = e.code ? `${e.code} ${e.message}` : e.message;
        }
      }
      return { ok: false, canceled: false, message: `合成に失敗しました (${endpoint}): ${detail}` };
    } finally {
      this.controllers.delete(controller);
    }
  }

  /**
   * サーバーから声の一覧を取得する。
   * GET /v1/audio/voices (Irodori-TTS-Server) が 404 の時は、GET /v1/models の各モデルの voices (irodori-cpu) から、設定のモデルの声を取る。
   * どちらも無いサーバーでは失敗を返す。設定の声は書き換えない (一覧は候補に出すだけ)
   */
  async listVoices(cfg: OpenAiTtsConfig): Promise<{ ok: true; voices: string[] } | { ok: false; message: string }> {
    const endpoint = buildVoicesEndpoint(cfg.url);
    try {
      const res = await axios.get(endpoint, { timeout: 10 * 1000, proxy: false });
      return { ok: true, voices: parseVoiceList(res.data) };
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 404) {
        const fromModels = await this.listVoicesFromModels(cfg);
        if (fromModels) return fromModels;
      }
      let detail = String(e);
      if (axios.isAxiosError(e)) {
        if (e.response) detail = `HTTP ${e.response.status}${e.response.status === 404 ? ' (このサーバーは声の一覧に対応していないようです)' : ''}`;
        else detail = e.code ? `${e.code} ${e.message}` : e.message;
      }
      log.info(`[openaiTts] 声の一覧を取得できません (${endpoint}): ${detail}`);
      return { ok: false, message: `声の一覧を取得できません (${endpoint}): ${detail}` };
    }
  }

  /** GET /v1/models の各モデルの voices から声の一覧を作る (irodori-cpu)。voices を載せないサーバーや取得の失敗では null */
  private async listVoicesFromModels(cfg: OpenAiTtsConfig): Promise<{ ok: true; voices: string[] } | { ok: false; message: string } | null> {
    const endpoint = buildModelsEndpoint(cfg.url);
    try {
      const res = await axios.get(endpoint, { timeout: 10 * 1000, proxy: false });
      const model = cfg.model?.trim() || DEFAULT_OPENAI_TTS_MODEL;
      const result = parseModelsVoices(res.data, model);
      if (!result) return null;
      if ('voices' in result) return { ok: true, voices: result.voices };
      const message = `モデル「${result.missingModel}」はサーバーにありません。サーバーのモデル: ${result.models.join(', ') || '(なし)'}`;
      log.info(`[openaiTts] ${message} (${endpoint})`);
      return { ok: false, message };
    } catch (e) {
      log.info(`[openaiTts] モデルの一覧を取得できません (${endpoint}): ${String(e)}`);
      return null;
    }
  }

  /** 合成中のリクエストをすべて打ち切る */
  abort() {
    for (const c of this.controllers) c.abort();
    this.controllers.clear();
  }
}

export default OpenAiTtsClient;
