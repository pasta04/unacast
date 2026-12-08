import * as React from 'react';
import { Box, Button, Typography } from '@mui/material';
import { invokeGetXLoginState, invokeXLogout, invokeXOpenLogin, invokeXShowPage, subscribeXLoginState } from '../ipc';

/**
 * X のログイン状態と、ログイン・ログアウト・配信ページの表示のボタン。
 * X の配信ページはログインしていないとチャットが表示されないことがあるため、アプリ内のウィンドウでログインしてもらう
 */
export const XLiveLogin: React.FC<{ isServerRunning: boolean; configured: boolean }> = ({ isServerRunning, configured }) => {
  const [loggedIn, setLoggedIn] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    invokeGetXLoginState().then((state) => setLoggedIn(state.loggedIn));
    return subscribeXLoginState((state) => setLoggedIn(state.loggedIn));
  }, []);

  return (
    <Box sx={{ mt: 0.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
      <Typography variant="caption" color="text.secondary">
        {loggedIn === null ? '' : loggedIn ? 'X にログイン中' : 'X にログインしていません'}
      </Typography>
      {loggedIn ? (
        <Button size="small" variant="outlined" onClick={() => invokeXLogout()}>
          ログアウト
        </Button>
      ) : (
        <Button size="small" variant="outlined" onClick={() => invokeXOpenLogin()}>
          X にログイン
        </Button>
      )}
      <Button size="small" variant="outlined" disabled={!isServerRunning || !configured} onClick={() => invokeXShowPage()}>
        読み取り中のページを表示
      </Button>
    </Box>
  );
};
