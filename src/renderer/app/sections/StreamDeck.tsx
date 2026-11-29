import * as React from 'react';
import { Box, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import type { RemoteControlStatus } from '../../../main/remoteControl';
import { invokeGetRemoteControlStatus, invokeSetRemoteControlSettings, subscribeRemoteControlStatus } from '../ipc';
import { SectionPanel, StatusDot } from './common';

/**
 * Stream Deck 連携 (リモート操作の受け口) の設定。
 * config ではなく main が持つ設定なので、「適用」を待たずにすぐ切り替える。
 */
export const StreamDeck: React.FC = () => {
  const [status, setStatus] = React.useState<RemoteControlStatus | null>(null);
  const [portText, setPortText] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void invokeGetRemoteControlStatus().then((s) => {
      if (!active) return;
      setStatus(s);
      setPortText(String(s.port));
    });
    const unsubscribe = subscribeRemoteControlStatus(setStatus);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const update = (patch: Partial<Pick<RemoteControlStatus, 'enabled' | 'port'>>) => {
    setBusy(true);
    void invokeSetRemoteControlSettings(patch)
      .then((s) => {
        setStatus(s);
        setPortText(String(s.port));
      })
      .finally(() => setBusy(false));
  };

  const port = Number(portText);
  const portValid = Number.isInteger(port) && port >= 1024 && port <= 65535;
  const commitPort = () => {
    if (!status) return;
    if (!portValid) {
      setPortText(String(status.port));
      return;
    }
    if (port !== status.port) update({ port });
  };

  const statusText = !status?.enabled
    ? '無効'
    : status.listening
      ? `待ち受け中 (127.0.0.1:${status.port})・接続中の Stream Deck: ${status.clients}`
      : `待ち受けできません${status.error ? ` (${status.error})` : ''}`;
  const dotColor = !status?.enabled ? 'gray' : status.listening ? 'green' : 'red';

  return (
    <SectionPanel
      title="Stream Deck 連携"
      help={
        <>
          <Box>Stream Deck のボタン・ダイヤルから、サーバーの起動・停止、読み上げの中断、チャットウィンドウの表示切り替え、音量の調整などができます。</Box>
          <Box sx={{ mt: 1 }}>
            使い方: リリースに添付している unacast の Stream Deck プラグイン (.streamDeckPlugin) をダブルクリックして Stream Deck に入れ、ここで「有効にする」をオンにしてください。
          </Box>
          <Box sx={{ mt: 1 }}>待ち受けはこの PC の中 (127.0.0.1) だけです。ポートを変えた場合は、Stream Deck のボタンの設定のポートも同じ値にしてください。</Box>
        </>
      }
    >
      <FormControlLabel
        control={<Switch checked={status?.enabled ?? false} disabled={!status || busy} onChange={(e) => update({ enabled: e.target.checked })} />}
        label="Stream Deck 連携を有効にする"
      />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
        <Typography variant="body2">待ち受けポート</Typography>
        <TextField
          size="small"
          value={portText}
          disabled={!status || busy}
          error={!portValid}
          onChange={(e) => setPortText(e.target.value.replace(/[^0-9]/g, ''))}
          onBlur={commitPort}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitPort();
          }}
          sx={{ width: 90 }}
        />
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        <StatusDot color={dotColor} />
        {statusText}
      </Typography>
    </SectionPanel>
  );
};
