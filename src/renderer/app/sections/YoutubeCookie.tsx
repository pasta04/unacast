import * as React from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Tooltip, Typography } from '@mui/material';
import CookieIcon from '@mui/icons-material/Cookie';
import { invokeGetYoutubeLoginState, invokeYoutubeClearCookies, invokeYoutubeImportCookies, invokeYoutubeTestLogin, subscribeYoutubeLoginState } from '../ipc';
import { HelpPopover } from './common';

/** 取り込める Cookie のファイルの大きさの上限 */
const MAX_FILE_BYTES = 1024 * 1024;
/** Cookie を取り込み済みの時のアイコンの色 */
const COOKIE_COLOR = '#d08a3c';

type Message = { severity: 'success' | 'error'; text: string };

/**
 * YouTube のボット確認への対処。ふだんのブラウザで YouTube にログインした時の Cookie を取り込む。
 * クッキーのアイコンは、取り込み済み (ログイン状態) なら色付き、未取り込みなら色無し。押すと取り込みのモーダルを開く
 */
export const YoutubeCookie: React.FC = () => {
  const [loggedIn, setLoggedIn] = React.useState<boolean | null>(null);
  const [open, setOpen] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<Message | null>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    invokeGetYoutubeLoginState().then((state) => setLoggedIn(state.loggedIn));
    return subscribeYoutubeLoginState((state) => setLoggedIn(state.loggedIn));
  }, []);

  const openDialog = () => {
    setMessage(null);
    setOpen(true);
  };

  const importFile = async (file: File | undefined) => {
    if (!file || busy) return;
    if (file.size > MAX_FILE_BYTES) {
      setMessage({ severity: 'error', text: 'ファイルが大きすぎます。YouTube の Cookie だけを書き出したファイルを選んでください。' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await invokeYoutubeImportCookies(await file.text());
      setMessage(
        result.ok
          ? { severity: 'success', text: `Cookie を ${result.count} 個取り込みました。書き出したファイルは、もう要らなければ削除してください。` }
          : { severity: 'error', text: result.message },
      );
    } catch (e) {
      setMessage({ severity: 'error', text: `取り込めませんでした。${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const clearCookies = async () => {
    setBusy(true);
    try {
      await invokeYoutubeClearCookies();
      setMessage({ severity: 'success', text: 'Cookie を削除しました。' });
    } finally {
      setBusy(false);
    }
  };

  /** 取り込んだ Cookie で YouTube にログインした状態になっているかを試す */
  const testLogin = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await invokeYoutubeTestLogin();
      setMessage({ severity: result.ok ? 'success' : 'error', text: result.message });
    } catch (e) {
      setMessage({ severity: 'error', text: `試せませんでした。${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const stateText = loggedIn === null ? '-' : loggedIn ? '取り込み済み (ログイン状態)' : '未取り込み';

  return (
    <>
      <Tooltip title={`YouTube の Cookie: ${stateText}`}>
        <IconButton size="small" aria-label="YouTube の Cookie を取り込む" onClick={openDialog} sx={{ color: loggedIn ? COOKIE_COLOR : 'text.disabled' }}>
          <CookieIcon fontSize="small" />
        </IconButton>
      </Tooltip>

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CookieIcon sx={{ color: loggedIn ? COOKIE_COLOR : 'text.disabled' }} />
          <Box sx={{ flexGrow: 1 }}>YouTube の Cookie を取り込む</Box>
          <HelpPopover>
            <Box>
              YouTube に「ログインして bot ではないことを確認してください」(ボット確認) を求められると、コメントを取得できなくなります。その場合は、YouTube にログインした時の
              Cookie を取り込んでください。取り込んだ Cookie を使って、ログインした状態でコメントを取得します。
            </Box>
            <Box sx={{ mt: 1 }}>手順:</Box>
            <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
              <li>ブラウザ (Chrome など) でシークレットウィンドウ (プライベートウィンドウ) を開き、YouTube にログインする</li>
              <li>同じタブで https://www.youtube.com/robots.txt を開く</li>
              <li>Cookie を書き出す拡張機能などで、youtube.com の Cookie をファイルに書き出す (cookies.txt (Netscape 形式) か JSON 形式)</li>
              <li>シークレットウィンドウを閉じる</li>
              <li>書き出したファイルを、この画面にドロップし、「テスト」で確かめる</li>
            </Box>
            <Box sx={{ mt: 1 }}>
              YouTube は、ブラウザで YouTube を開いている間、ログインの Cookie を入れ替え、古いものを使えなくします。ふだんのウィンドウから書き出すと、取り込んだ Cookie
              がすぐに使えなくなるため、シークレットウィンドウで書き出して、すぐ閉じてください。
            </Box>
            <Box sx={{ mt: 1 }}>Google は、アプリの中に組み込んだ画面からのログインを受け付けないため、このアプリの中ではログインできません。</Box>
            <Box sx={{ mt: 1 }}>
              Cookie はアカウントの鍵にあたります。書き出したファイルは、取り込んだら削除してください。取り込んだ Cookie はこのアプリの中にだけ保存され、「Cookie
              削除」で消せます。ブラウザで YouTube からログアウトすると、取り込んだ Cookie も使えなくなります。その時はもう一度取り込んでください。
            </Box>
          </HelpPopover>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1 }}>
            状態: {stateText}
          </Typography>
          <Box
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInput.current?.click();
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void importFile(e.dataTransfer.files[0]);
            }}
            sx={{
              border: '2px dashed',
              borderColor: dragging ? 'primary.main' : 'divider',
              bgcolor: dragging ? 'action.hover' : 'transparent',
              borderRadius: 1,
              py: 4,
              px: 2,
              textAlign: 'center',
              cursor: busy ? 'progress' : 'pointer',
              color: 'text.secondary',
            }}
          >
            <Typography variant="body2">{busy ? '処理中…' : 'ここに Cookie のファイル (cookies.txt / JSON) をドロップ'}</Typography>
            <Typography variant="caption">またはクリックしてファイルを選ぶ</Typography>
          </Box>
          <input
            ref={fileInput}
            type="file"
            accept=".txt,.json,text/plain,application/json"
            hidden
            onChange={(e) => {
              void importFile(e.target.files?.[0]);
              // 同じファイルを続けて選んでも取り込めるように空にする
              e.target.value = '';
            }}
          />
          {message && (
            <Alert severity={message.severity} sx={{ mt: 1 }}>
              {message.text}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ justifyContent: 'space-between', px: 3, pb: 2 }}>
          <Button onClick={() => setOpen(false)}>閉じる</Button>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button variant="outlined" disabled={!loggedIn || busy} onClick={() => void testLogin()}>
              テスト
            </Button>
            <Button color="error" variant="outlined" disabled={!loggedIn || busy} onClick={() => void clearCookies()}>
              Cookie 削除
            </Button>
          </Box>
        </DialogActions>
      </Dialog>
    </>
  );
};
