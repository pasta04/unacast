import type { StartServerResult } from '../../main/const';
import { useAppStore } from './store';
import { invokeStartServer, invokeStopServer, sendChatWindowCss } from './ipc';

/** サーバーを起動できるか (設定画面の準備ができていて、起動中・起動処理中でない) */
export const canStartServer = () => {
  const { isConfigReady, isServerRunning, isServerStarting, config } = useAppStore.getState();
  return isConfigReady && !isServerRunning && !isServerStarting && !!config.port;
};

/**
 * サーバーを起動する (「サーバー起動」ボタン・Stream Deck・MCP サーバーから呼ぶ)。起動できない状態なら何もしない。
 * 待ち受けに失敗した時は理由をダイアログで知らせ、戻り値でも返す
 */
export const startServer = async (): Promise<StartServerResult> => {
  if (!canStartServer()) return { ok: false, message: '今はサーバーを起動できません (設定画面の準備中か、起動の途中か、すでに起動しています)' };
  const { persist, markApplied, setServerRunning, setServerStarting, openAlert } = useAppStore.getState();
  persist();
  setServerStarting(true);
  try {
    const result = await invokeStartServer(useAppStore.getState().config);
    if (!result.ok) {
      // 待ち受けに失敗した。main 側は起動していない状態に戻っている
      openAlert(result.message);
      return result;
    }
    sendChatWindowCss(useAppStore.getState().config.chatWindowCss);
    markApplied();
    setServerRunning(true);
    return { ok: true };
  } catch (e) {
    const message = `サーバーを起動できませんでした。${e instanceof Error ? e.message : String(e)}`;
    openAlert(message);
    return { ok: false, message };
  } finally {
    setServerStarting(false);
  }
};

/** サーバーを停止する (停止の確認ダイアログの OK と Stream Deck から呼ぶ)。起動中でなければ何もしない */
export const stopServer = async () => {
  if (!useAppStore.getState().isServerRunning) return false;
  // ポートを放し終えてから「停止中」に戻す (直後の起動で EADDRINUSE にならないように)
  try {
    await invokeStopServer();
  } finally {
    useAppStore.getState().setServerRunning(false);
  }
  return true;
};
