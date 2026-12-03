import * as React from 'react';
import electron from 'electron';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Link, TextField, Tooltip, Typography } from '@mui/material';
import KeyIcon from '@mui/icons-material/Key';
import type { YoutubeApiKeyState } from '../../../main/youtube-chat/youtubeApiKey';
import { invokeClearYoutubeApiKey, invokeGetYoutubeApiKeyState, invokeSetYoutubeApiKey, invokeTestYoutubeApiKey } from '../ipc';
import { HelpPopover } from './common';

/** API キーを登録済みの時のアイコンの色 */
const KEY_COLOR = '#3c8ad0';
const CONSOLE_URL = 'https://console.cloud.google.com/apis/library/youtube.googleapis.com';

type Message = { severity: 'success' | 'error'; text: string };

/**
 * YouTube Data API の API キー (利用者が自分の Google Cloud のプロジェクトで作ったもの) の登録。
 * 鍵のアイコンは、登録済みなら色付き、未登録なら色無し。押すと登録のモーダルを開く。
 * キーは main 側に暗号化して保存し、画面には末尾 4 文字だけを出す
 */
export const YoutubeApiKey: React.FC = () => {
  const [state, setState] = React.useState<YoutubeApiKeyState | null>(null);
  const [open, setOpen] = React.useState(false);
  const [input, setInput] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<Message | null>(null);

  React.useEffect(() => {
    void invokeGetYoutubeApiKeyState().then(setState);
  }, []);

  const openDialog = () => {
    setMessage(null);
    setInput('');
    setOpen(true);
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (e) {
      setMessage({ severity: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const result = await invokeSetYoutubeApiKey(input);
      setState(result.state);
      if (!result.ok) {
        setMessage({ severity: 'error', text: result.message ?? '登録できませんでした。' });
        return;
      }
      setInput('');
      // 登録したらそのまま使えるか試す
      const test = await invokeTestYoutubeApiKey();
      setMessage({
        severity: test.ok ? 'success' : 'error',
        text: test.ok ? `API キーを登録しました。${test.message}` : `API キーを登録しましたが、使えませんでした。${test.message}`,
      });
    });

  const test = () =>
    run(async () => {
      const result = await invokeTestYoutubeApiKey();
      setMessage({ severity: result.ok ? 'success' : 'error', text: result.message });
    });

  const clear = () =>
    run(async () => {
      setState(await invokeClearYoutubeApiKey());
      setMessage({ severity: 'success', text: 'API キーを削除しました。' });
    });

  const registered = state?.registered === true;
  const stateText = state === null ? '-' : registered ? `登録済み (末尾 ${state.hint})` : '未登録';

  return (
    <>
      <Tooltip title={`YouTube Data API の API キー: ${stateText}`}>
        <IconButton size="small" aria-label="YouTube Data API の API キーを登録する" onClick={openDialog} sx={{ color: registered ? KEY_COLOR : 'text.disabled' }}>
          <KeyIcon fontSize="small" />
        </IconButton>
      </Tooltip>

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <KeyIcon sx={{ color: registered ? KEY_COLOR : 'text.disabled' }} />
          <Box sx={{ flexGrow: 1 }}>YouTube Data API の API キー</Box>
          <HelpPopover>
            <Box>取得方法を「YouTube Data API」にすると、YouTube の公式の API でコメントを取得します。ボット確認は起きませんが、自分で作った API キーが必要です。</Box>
            <Box sx={{ mt: 1 }}>API キーの作り方:</Box>
            <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
              <li>Google Cloud のコンソールにログインし、プロジェクトを作る (既にあれば、それを使ってもよい)</li>
              <li>「API とサービス」の「ライブラリ」で「YouTube Data API v3」を探し、有効にする</li>
              <li>「API とサービス」の「認証情報」で「認証情報を作成」から「API キー」を作る</li>
              <li>作った API キーの「API の制限」で「YouTube Data API v3」だけを選ぶ (おすすめ)。「アプリケーションの制限」は「なし」のままにする</li>
              <li>API キーをコピーして、この画面に貼り付けて「登録」を押す</li>
            </Box>
            <Box sx={{ mt: 1 }}>
              API には 1 日に使える量 (割り当て。既定は 10,000 ユニット、太平洋時間の 0 時に戻る) があります。コメントの取得 1 回で 5 ユニットを使うので、取得間隔が 10 秒なら約 5.5
              時間、20 秒なら約 11 時間取り続けられます。既定の割り当ての範囲では料金はかかりません。
            </Box>
            <Box sx={{ mt: 1 }}>
              公式の API では、カスタム絵文字は画像ではなく :名前: の文字で届くため、チャットのページから画像を調べて表示します。調べられない時は文字のまま出ます。
            </Box>
            <Box sx={{ mt: 1 }}>
              API キーは、他人に知られると割り当てを使われてしまいます。このアプリの中にだけ、暗号化して保存します (設定の書き出し・MCP・ログには出しません)。
            </Box>
          </HelpPopover>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1 }}>
            状態: {stateText}
          </Typography>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <TextField
              size="small"
              type="password"
              autoComplete="off"
              placeholder={registered ? '登録し直す時は、新しい API キーを貼り付け' : 'API キーを貼り付け'}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && input.trim()) void save();
              }}
              disabled={busy}
              sx={{ flexGrow: 1 }}
            />
            <Button variant="contained" size="small" disabled={busy || !input.trim()} onClick={() => void save()}>
              登録
            </Button>
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            API キーは{' '}
            <Link component="button" type="button" onClick={() => void electron.shell.openExternal(CONSOLE_URL)} sx={{ verticalAlign: 'baseline' }}>
              Google Cloud のコンソール
            </Link>{' '}
            で作れます (作り方は右上の ? を見てください)。
          </Typography>
          {message && (
            <Alert severity={message.severity} sx={{ mt: 1 }}>
              {message.text}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy || !registered} onClick={() => void test()}>
            テスト
          </Button>
          <Button color="error" disabled={busy || !registered} onClick={() => void clear()}>
            削除
          </Button>
          <Button onClick={() => setOpen(false)}>閉じる</Button>
        </DialogActions>
      </Dialog>
    </>
  );
};
