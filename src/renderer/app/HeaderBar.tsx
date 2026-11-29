import * as React from 'react';
import { Box, Button, Link, TextField, Typography } from '@mui/material';
import electron from 'electron';
import { useAppStore } from './store';
import { SpeechStopButton } from './SpeechStopButton';
import { invokeStartServer, sendApplyConfig, sendChatWindowCss, sendCommentTest } from './ipc';

const intOrZero = (raw: string) => {
  const v = parseInt(raw, 10);
  return Number.isNaN(v) ? 0 : v;
};

export const HeaderBar: React.FC = () => {
  const config = useAppStore((s) => s.config);
  const appliedConfig = useAppStore((s) => s.appliedConfig);
  const setConfig = useAppStore((s) => s.setConfig);
  const persist = useAppStore((s) => s.persist);
  const markApplied = useAppStore((s) => s.markApplied);
  const isServerRunning = useAppStore((s) => s.isServerRunning);
  const setServerRunning = useAppStore((s) => s.setServerRunning);
  const setConfirmStopOpen = useAppStore((s) => s.setConfirmStopOpen);
  const isConfigReady = useAppStore((s) => s.isConfigReady);
  const audioDeviceLoadStatus = useAppStore((s) => s.audioDeviceLoadStatus);
  const openAlert = useAppStore((s) => s.openAlert);
  /** 起動を要求してから、待ち受けの成否が分かるまでの間 */
  const [isStarting, setStarting] = React.useState(false);

  const isDirty = React.useMemo(() => JSON.stringify(config) !== JSON.stringify(appliedConfig), [config, appliedConfig]);

  const handleApply = () => {
    persist();
    sendApplyConfig(useAppStore.getState().config);
    sendChatWindowCss(useAppStore.getState().config.chatWindowCss);
    markApplied();
  };

  const handleStart = async () => {
    if (!config.port || isStarting) return;
    persist();
    setStarting(true);
    try {
      const result = await invokeStartServer(useAppStore.getState().config);
      if (!result.ok) {
        // 待ち受けに失敗した。main 側は起動していない状態に戻っている
        openAlert(result.message);
        return;
      }
      sendChatWindowCss(useAppStore.getState().config.chatWindowCss);
      markApplied();
      setServerRunning(true);
    } catch (e) {
      openAlert(`サーバーを起動できませんでした。${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setStarting(false);
    }
  };

  const handleStop = () => {
    setConfirmStopOpen(true);
  };

  const handleTest = () => {
    sendCommentTest(useAppStore.getState().config);
  };

  const serverUrl = `http://localhost:${config.port}`;

  return (
    <Box sx={{ position: 'sticky', top: 0, zIndex: 10, backgroundColor: 'background.paper', py: 0.5, mb: 0.5, borderBottom: '1px solid #eee' }}>
      <Typography variant="caption" color="text.secondary">
        サーバー起動、適用ボタンクリックで設定が反映されます。
      </Typography>

      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mt: 0.5 }}>
        <Button variant="contained" disabled={!isConfigReady || !isDirty} onClick={handleApply}>
          適用
        </Button>
        <Button variant="contained" color="primary" disabled={!isConfigReady || isServerRunning || isStarting} onClick={handleStart}>
          サーバー起動
        </Button>
        <Button variant="contained" color="primary" disabled={!isServerRunning} onClick={handleStop}>
          停止
        </Button>
        <Button variant="outlined" sx={{ ml: 1 }} onClick={handleTest}>
          テスト
        </Button>
        <SpeechStopButton />
        {!isServerRunning ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ml: 1 }}>
            <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
              待ち受けポート:
            </Typography>
            <Typography variant="body2" color="text.secondary">
              http://localhost:
            </Typography>
            <TextField
              size="small"
              value={String(config.port)}
              onChange={(e) => setConfig('port', intOrZero(e.target.value))}
              slotProps={{ htmlInput: { pattern: '[0-9]{0,4}?' } }}
              sx={{ width: 70 }}
            />
          </Box>
        ) : (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ml: 1 }}>
            <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
              サーバURL:
            </Typography>
            <Link component="button" type="button" onClick={() => electron.shell.openExternal(serverUrl)} sx={{ cursor: 'pointer' }}>
              {serverUrl}
            </Link>
          </Box>
        )}
      </Box>

      {/* オーディオデバイス列挙の進行状況。取得完了までは起動・適用ボタンが disabled のため理由を示す */}
      {!isConfigReady && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          オーディオデバイスの読み込み中です… 完了するとサーバーを起動できます。
        </Typography>
      )}
      {isConfigReady && audioDeviceLoadStatus === 'gaveUp' && (
        <Typography variant="caption" sx={{ display: 'block', color: 'warning.main' }}>
          オーディオデバイスを取得できませんでした。サーバーは起動できますが、着信音・読み上げの出力先が正しいか確認してください。「サウンド」の再読込で再取得できます。
        </Typography>
      )}
    </Box>
  );
};
