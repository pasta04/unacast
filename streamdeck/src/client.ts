/**
 * unacast 本体への接続。
 *
 * unacast の「Stream Deck 連携」の受け口 (ws://127.0.0.1:<port>) に WebSocket でつなぎ、状態を受け取り、操作を送る。
 * unacast が起動していない・連携が無効の間は、一定間隔でつなぎ直し続ける。
 */
import streamDeck from '@elgato/streamdeck';
import { REMOTE_PROTOCOL_VERSION, type RemoteCommand, type RemoteComment, type RemoteState } from './protocol';

export const DEFAULT_PORT = 3940;
const RECONNECT_INTERVAL_MS = 3000;
/** 覚えておくコメントの件数 (ダイヤルでさかのぼれる範囲) */
export const COMMENT_HISTORY = 100;

export type ConnectionState =
  /** つながっていない (unacast が起動していない、連携が無効、ポートが違う) */
  | 'disconnected'
  /** つながったが、unacast とプラグインのバージョンが合わない */
  | 'incompatible'
  | 'connected';

export const parsePort = (value: unknown): number => {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_PORT;
};

class UnacastClient {
  /** 最後に受け取った状態。つながっていなければ null */
  state: RemoteState | null = null;
  connection: ConnectionState = 'disconnected';
  /** 受信したコメント (古い順) */
  comments: RemoteComment[] = [];
  private port = DEFAULT_PORT;
  private ws: WebSocket | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly commentListeners = new Set<(added: number, reset: boolean) => void>();

  /** 状態・接続の変化を購読する */
  subscribe(listener: () => void) {
    this.listeners.add(listener);
  }

  /** コメントの受信を購読する。added は増えた件数、reset はこれまでの分を捨てたか */
  subscribeComments(listener: (added: number, reset: boolean) => void) {
    this.commentListeners.add(listener);
  }

  /** つなぎ始める。ポートが変わった時も呼ぶ */
  start(port: number) {
    if (this.ws && port === this.port) return;
    this.port = port;
    this.close();
    this.connect();
  }

  /** 操作を送る。つながっていなければ false */
  send(command: RemoteCommand): boolean {
    if (this.connection !== 'connected' || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: 'command', ...command }));
    return true;
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (e) {
        streamDeck.logger.error(e);
      }
    }
  }

  private setDisconnected() {
    const changed = this.connection !== 'disconnected' || this.state !== null;
    this.connection = 'disconnected';
    this.state = null;
    if (changed) this.notify();
  }

  private close() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
    this.setDisconnected();
  }

  private connect() {
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
    this.ws = ws;
    ws.onopen = () => streamDeck.logger.info(`connected to unacast (port ${this.port})`);
    ws.onmessage = (event) => {
      let message: any;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message?.type === 'state') {
        if (message.version !== REMOTE_PROTOCOL_VERSION) {
          this.connection = 'incompatible';
          this.state = null;
        } else {
          this.connection = 'connected';
          this.state = message.state;
        }
        this.notify();
      } else if (message?.type === 'comments' && Array.isArray(message.comments)) {
        const reset = message.reset === true;
        this.comments = (reset ? message.comments : [...this.comments, ...message.comments]).slice(-COMMENT_HISTORY);
        for (const listener of this.commentListeners) listener(message.comments.length, reset);
      } else if (message?.type === 'result' && !message.ok) {
        streamDeck.logger.warn(`command failed: ${message.error}`);
      }
    };
    ws.onerror = () => {
      // 続いて onclose が呼ばれるので、つなぎ直しはそちらで行う
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setDisconnected();
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (!this.ws) this.connect();
      }, RECONNECT_INTERVAL_MS);
    };
  }
}

export const client = new UnacastClient();
