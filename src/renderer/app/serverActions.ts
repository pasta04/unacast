import { useAppStore } from './store';
import { invokeStartServer, invokeStopServer, sendChatWindowCss } from './ipc';

/** サーバーを起動できるか (設定画面の準備ができていて、起動中・起動処理中でない) */
export const canStartServer = () => {
  const { isConfigReady, isServerRunning, isServerStarting, config } = useAppStore.getState();
  return isConfigReady && !isServerRunning && !isServerStarting && !!config.port;
};

/**
 * サーバーを起動する (「サーバー起動」ボタンと Stream Deck から呼ぶ)。起動できない状態なら何もしない。
 * 待ち受けに失敗した時は理由をダイアログで知らせる
 */
export const startServer = async () => {
  if (!canStartServer()) return false;
  const { persist, markApplied, setServerRunning, setServerStarting, openAlert } = useAppStore.getState();
  persist();
  setServerStarting(true);
  try {
    const result = await invokeStartServer(useAppStore.getState().config);
    if (!result.ok) {
      // 待ち受けに失敗した。main 側は起動していない状態に戻っている
      openAlert(result.message);
      return false;
    }
    sendChatWindowCss(useAppStore.getState().config.chatWindowCss);
    markApplied();
    setServerRunning(true);
    return true;
  } catch (e) {
    openAlert(`サーバーを起動できませんでした。${e instanceof Error ? e.message : String(e)}`);
    return false;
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
