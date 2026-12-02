import * as React from 'react';
import { Box, Button, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import type { McpStatus } from '../../../main/mcpServer';
import { invokeGetMcpStatus, invokeSetMcpSettings, subscribeMcpStatus } from '../ipc';
import { writeClipboardText } from '../../clipboard';
import { SectionPanel, StatusDot } from './common';

/**
 * MCP サーバー (エージェントからの参照・操作の受け口) の設定。
 * config ではなく main が持つ設定なので、「適用」を待たずにすぐ切り替える。
 */
export const McpServer: React.FC = () => {
  const [status, setStatus] = React.useState<McpStatus | null>(null);
  const [portText, setPortText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  /** 直前に登録コマンドをコピーしたエージェント */
  const [copied, setCopied] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    void invokeGetMcpStatus().then((s) => {
      if (!active) return;
      setStatus(s);
      setPortText(String(s.port));
    });
    const unsubscribe = subscribeMcpStatus(setStatus);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const update = (patch: Partial<Pick<McpStatus, 'enabled' | 'port' | 'allowWrite'>>) => {
    setBusy(true);
    void invokeSetMcpSettings(patch)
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

  /** エージェントごとの登録コマンド */
  const commands = status
    ? [
        { agent: 'Claude Code', command: `claude mcp add --transport http unacast ${status.url}` },
        { agent: 'Codex', command: `codex mcp add unacast --url ${status.url}` },
      ]
    : [];
  const copyCommand = (agent: string, command: string) => {
    void writeClipboardText(command).then(() => {
      setCopied(agent);
      setTimeout(() => setCopied((current) => (current === agent ? null : current)), 1500);
    });
  };

  const statusText = !status?.enabled ? '無効' : status.listening ? `待ち受け中 (${status.url})` : `待ち受けできません${status.error ? ` (${status.error})` : ''}`;
  const dotColor = !status?.enabled ? 'gray' : status.listening ? 'green' : 'red';

  return (
    <SectionPanel
      title="MCP サーバー"
      help={
        <>
          <Box>
            Claude Code・Codex などの AI エージェントから、unacast の状態や受信したコメントを見たり、設定を変えたり、サーバーの起動・停止などの操作をしたりできます (MCP: Model
            Context Protocol)。
          </Box>
          <Box sx={{ mt: 1 }}>
            使い方: 「MCP サーバーを有効にする」をオンにし、エージェントに下の URL を登録してください。Claude Code・Codex
            なら、それぞれの「登録コマンドをコピー」で写したコマンドを実行します。そのほかのエージェントでは、HTTP (Streamable HTTP) の MCP サーバーとして URL
            を登録してください。URL で登録できないアプリでは、npx mcp-remote (URL) を中継に使えます。
          </Box>
          <Box sx={{ mt: 1 }}>Claude Code の登録は、コマンドを実行したフォルダだけで有効です。どのフォルダでも使うには、claude mcp add の後に --scope user を付けてください。</Box>
          <Box sx={{ mt: 1 }}>
            「設定の変更・操作を許可する」がオフの間は、状態・コメント・設定を見ることだけができます。オンにすると、エージェントが全ての設定を変えたり、サーバーを止めたり、コメントを流したりできるようになります。
            切り替えた後、エージェントから見えるツールが変わらない時は、エージェントで MCP サーバーにつなぎ直すか、エージェントを起動し直してください。
          </Box>
          <Box sx={{ mt: 1 }}>待ち受けはこの PC の中 (127.0.0.1) だけです。</Box>
        </>
      }
    >
      <FormControlLabel
        control={<Switch checked={status?.enabled ?? false} disabled={!status || busy} onChange={(e) => update({ enabled: e.target.checked })} />}
        label="MCP サーバーを有効にする"
      />
      <FormControlLabel
        control={<Switch checked={status?.allowWrite ?? false} disabled={!status || busy} onChange={(e) => update({ allowWrite: e.target.checked })} />}
        label="設定の変更・操作を許可する"
        sx={{ display: 'block' }}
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
      {commands.map(({ agent, command }) => (
        <Box key={agent} sx={{ mt: 1 }}>
          <Button size="small" variant="outlined" onClick={() => copyCommand(agent, command)}>
            {copied === agent ? 'コピーしました' : `${agent} の登録コマンドをコピー`}
          </Button>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, wordBreak: 'break-all' }}>
            {command}
          </Typography>
        </Box>
      ))}
    </SectionPanel>
  );
};
