import * as React from 'react';
import { Box, Button, ButtonGroup, Dialog, DialogActions, DialogContent, DialogTitle, Link, Menu, MenuItem, TextField, Typography } from '@mui/material';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import electron from 'electron';
import { useAppStore } from './store';
import { SpeechStopButton } from './SpeechStopButton';
import { sendApplyConfig, sendChatWindowCss, sendCommentTest } from './ipc';
import { startServer } from './serverActions';

const intOrZero = (raw: string) => {
  const v = parseInt(raw, 10);
  return Number.isNaN(v) ? 0 : v;
};

/**
 * 「テスト」ボタン。押すとテストのコメントを流す (表示・着信音・読み上げの確認)。
 * ▼ から「文を指定してテスト」を選ぶと、名前と本文を入れて流せる (読み方や辞書の確かめ用)
 */
const CommentTestButton: React.FC = () => {
  const [menuAnchor, setMenuAnchor] = React.useState<HTMLElement | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  // 前に入れた名前・本文は、もう一度開いた時にも残しておく (同じ文で読み比べやすいように)
  const [name, setName] = React.useState('');
  const [text, setText] = React.useState('');

  const handleSubmit = () => {
    sendCommentTest(useAppStore.getState().config, { name, text });
    setDialogOpen(false);
  };

  return (
    <>
      <ButtonGroup variant="outlined" sx={{ ml: 1 }}>
        <Button onClick={() => sendCommentTest(useAppStore.getState().config)}>テスト</Button>
        <Button size="small" aria-label="テストの種類を選ぶ" onClick={(e) => setMenuAnchor(e.currentTarget)} sx={{ px: 0, minWidth: 24 }}>
          <ArrowDropDownIcon fontSize="small" />
        </Button>
      </ButtonGroup>
      <Menu anchorEl={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)}>
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setDialogOpen(true);
          }}
        >
          文を指定してテスト…
        </MenuItem>
      </Menu>
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>文を指定してテスト</DialogTitle>
        <DialogContent>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            入れた名前と本文で、テストのコメントを流します。読み上げは選んでいる読み子で、読み上げテンプレート・辞書も通ります。
          </Typography>
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
            名前
          </Typography>
          <TextField fullWidth size="small" placeholder="ななしさん" value={name} onChange={(e) => setName(e.target.value)} />
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 1.5 }}>
            本文
          </Typography>
          <TextField
            fullWidth
            size="small"
            multiline
            minRows={3}
            placeholder="空の場合は、決まった文からランダムに選びます"
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoFocus
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)}>キャンセル</Button>
          <Button variant="contained" onClick={handleSubmit}>
            流す
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export const HeaderBar: React.FC = () => {
  const config = useAppStore((s) => s.config);
  const appliedConfig = useAppStore((s) => s.appliedConfig);
  const setConfig = useAppStore((s) => s.setConfig);
  const persist = useAppStore((s) => s.persist);
  const markApplied = useAppStore((s) => s.markApplied);
  const isServerRunning = useAppStore((s) => s.isServerRunning);
  const setConfirmStopOpen = useAppStore((s) => s.setConfirmStopOpen);
  const isConfigReady = useAppStore((s) => s.isConfigReady);
  const audioDeviceLoadStatus = useAppStore((s) => s.audioDeviceLoadStatus);
  const isStarting = useAppStore((s) => s.isServerStarting);

  const isDirty = React.useMemo(() => JSON.stringify(config) !== JSON.stringify(appliedConfig), [config, appliedConfig]);

  const handleApply = () => {
    persist();
    sendApplyConfig(useAppStore.getState().config);
    sendChatWindowCss(useAppStore.getState().config.chatWindowCss);
    markApplied();
  };

  const handleStart = () => {
    void startServer();
  };

  const handleStop = () => {
    setConfirmStopOpen(true);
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
        <CommentTestButton />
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
