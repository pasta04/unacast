import axios from 'axios';
import log from 'electron-log';
import { buildSpeechEndpoint, buildSpeechRequestBody, buildVoicesEndpoint, parseExtraParams, parseVoiceList, type OpenAiTtsConfig } from './params';

/**
 * OpenAI 互換 TTS API (POST /v1/audio/speech) の読み子。
 * Irodori-TTS-Server (既定 http://127.0.0.1:8088) などの OpenAI 互換サーバーにつなぐ。
 */

class OpenAiTtsClient {
  /** 合成中のリクエスト。中断時に打ち切る */
  private controllers = new Set<AbortController>();
  /** 同じ失敗を読み上げのたびにログへ並べないための直前のエラー */
  private lastError = '';

  /** 音声を合成して音声データを返す (再生はしない)。失敗・中断時は null */
  async synthesize(cfg: OpenAiTtsConfig, text: string): Promise<Uint8Array | null> {
    const result = await this.request(cfg, text);
    if (result.ok) {
      this.lastError = '';
      return result.audio;
    }
    if (result.canceled) return null;
    // 同じ失敗が続く時はログを 1 回だけにする
    if (result.message !== this.lastError) log.error(`[openaiTts] ${result.message}`);
    this.lastError = result.message;
    return null;
  }

  /** 合成を試す。失敗の理由を返すので、設定画面のテスト再生にも使う */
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
          // エラー本文 (JSON) は arraybuffer で届くので文字列に戻す
          const body = e.response.data
            ? Buffer.from(e.response.data as ArrayBuffer)
                .toString('utf-8')
                .slice(0, 500)
            : '';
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

  /** サーバーから声の一覧を取得する (GET /v1/audio/voices)。一覧の API を持たないサーバーでは失敗を返す */
  async listVoices(cfg: OpenAiTtsConfig): Promise<{ ok: true; voices: string[] } | { ok: false; message: string }> {
    const endpoint = buildVoicesEndpoint(cfg.url);
    try {
      const res = await axios.get(endpoint, { timeout: 10 * 1000, proxy: false });
      return { ok: true, voices: parseVoiceList(res.data) };
    } catch (e) {
      let detail = String(e);
      if (axios.isAxiosError(e)) {
        if (e.response) detail = `HTTP ${e.response.status}${e.response.status === 404 ? ' (このサーバーは声の一覧に対応していないようです)' : ''}`;
        else detail = e.code ? `${e.code} ${e.message}` : e.message;
      }
      log.info(`[openaiTts] 声の一覧を取得できません (${endpoint}): ${detail}`);
      return { ok: false, message: `声の一覧を取得できません (${endpoint}): ${detail}` };
    }
  }

  /** 合成中のリクエストをすべて打ち切る */
  abort() {
    for (const c of this.controllers) c.abort();
    this.controllers.clear();
  }
}

export default OpenAiTtsClient;
