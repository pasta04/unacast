import { useAppStore } from './store';
import { sendChatWindowCss, sendStartServer, sendStopServer } from './ipc';

/** サーバーを起動できるか (設定画面の準備ができていて、起動中でない) */
export const canStartServer = () => {
  const { isConfigReady, isServerRunning, config } = useAppStore.getState();
  return isConfigReady && !isServerRunning && !!config.port;
};

/** サーバーを起動する (「サーバー起動」ボタンと Stream Deck から呼ぶ)。起動できない状態なら何もしない */
export const startServer = () => {
  if (!canStartServer()) return false;
  const { persist, markApplied, setServerRunning } = useAppStore.getState();
  persist();
  sendStartServer(useAppStore.getState().config);
  sendChatWindowCss(useAppStore.getState().config.chatWindowCss);
  markApplied();
  setServerRunning(true);
  return true;
};

/** サーバーを停止する (停止の確認ダイアログの OK と Stream Deck から呼ぶ)。起動中でなければ何もしない */
export const stopServer = () => {
  if (!useAppStore.getState().isServerRunning) return false;
  sendStopServer();
  useAppStore.getState().setServerRunning(false);
  return true;
};
