import * as React from 'react';
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  IconButton,
  MenuItem,
  Radio,
  RadioGroup,
  Slider,
  TextField,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import RefreshIcon from '@mui/icons-material/Refresh';
import { useAppStore } from '../store';
import type { AppConfig } from '../config';
import { SectionPanel, SubPanel, StatusDot, getStatusColor, HelpPopover } from './common';
import { findUnknownPlaceholders } from '../../../main/yomikoTemplate';
import { parseResNumberList } from '../../../main/speechText';
import { parseExtraParams } from '../../../main/openaiTts/params';
import { invokeListOpenAiTtsVoices, invokeTestOpenAiTts } from '../ipc';

type YomikoType = AppConfig['typeYomiko'];

const yomikoOptions: { value: YomikoType; label: string }[] = [
  { value: 'none', label: '使用しない' },
  { value: 'tamiyasu', label: '民安★Talk' },
  { value: 'bouyomi', label: '棒読みちゃん' },
  { value: 'voicevox', label: 'VOICE VOX' },
  { value: 'openaiTts', label: 'OpenAI互換TTS' },
];

/** テンプレートのソース別設定の行定義。anonymous=true のソースだけ匿名用テンプレートを持てる */
const TEMPLATE_SOURCE_DEFS: { key: CommentSource; label: string; anonymous: boolean }[] = [
  { key: 'bbs', label: '掲示板', anonymous: true },
  { key: 'jpnkn', label: 'jpnkn Fast', anonymous: true },
  { key: 'youtube', label: 'YouTube', anonymous: false },
  { key: 'twitch', label: 'Twitch', anonymous: false },
  { key: 'niconico', label: 'ニコ生', anonymous: true },
  { key: 'twitcasting', label: 'ツイキャス', anonymous: false },
  { key: 'stt', label: '音声認識', anonymous: false },
  { key: 'external', label: '外部API', anonymous: false },
];

/** テンプレート入力の検証。未知のプレースホルダがあればエラーメッセージを返す */
const validateTemplate = (template: string): string => {
  const unknown = findUnknownPlaceholders(template);
  return unknown.length > 0 ? `不明なプレースホルダ: ${unknown.join(' ')}` : '';
};

/** 読み上げスキップのレス番号入力の検証。数字以外のトークンがあればエラーメッセージを返す */
const validateSkipResNumbers = (raw: string): string => {
  const { invalid } = parseResNumberList(raw);
  return invalid.length > 0 ? `数字以外の指定があります: ${invalid.join(' ')}` : '';
};

type TemplateDraftRow = { template: string; anonymousTemplate: string };

/**
 * 読み上げテンプレートのソース別設定ダイアログ。
 * ドラフト編集 + キャンセル/OK 方式 (NGワード編集と同じパターン)。
 * 空欄 = 既定テンプレートを使う。
 */
const YomikoTemplateDialog: React.FC = () => {
  const open = useAppStore((s) => s.yomikoTemplateDialogOpen);
  const setOpen = useAppStore((s) => s.setYomikoTemplateDialogOpen);
  const setConfig = useAppStore((s) => s.setConfig);

  const [draft, setDraft] = React.useState<Record<string, TemplateDraftRow>>({});
  const [draftBbsName, setDraftBbsName] = React.useState('');

  React.useEffect(() => {
    if (!open) return;
    const cfg = useAppStore.getState().config;
    const next: Record<string, TemplateDraftRow> = {};
    for (const def of TEMPLATE_SOURCE_DEFS) {
      const per = cfg.yomikoTemplate.perSource[def.key];
      next[def.key] = { template: per?.template ?? '', anonymousTemplate: per?.anonymousTemplate ?? '' };
    }
    setDraft(next);
    setDraftBbsName(cfg.bbsAnonymousName ?? '');
  }, [open]);

  const updateRow = (key: string, patch: Partial<TemplateDraftRow>) => {
    setDraft((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
  };

  const errors: Record<string, { template: string; anonymousTemplate: string }> = {};
  let hasInvalid = false;
  for (const def of TEMPLATE_SOURCE_DEFS) {
    const row = draft[def.key];
    const e = { template: row ? validateTemplate(row.template) : '', anonymousTemplate: row ? validateTemplate(row.anonymousTemplate) : '' };
    if (e.template || e.anonymousTemplate) hasInvalid = true;
    errors[def.key] = e;
  }

  const cancel = () => setOpen(false);
  const submit = () => {
    const cfg = useAppStore.getState().config;
    const perSource: AppConfig['yomikoTemplate']['perSource'] = {};
    for (const def of TEMPLATE_SOURCE_DEFS) {
      const row = draft[def.key];
      if (!row) continue;
      const template = row.template.trim();
      const anonymousTemplate = def.anonymous ? row.anonymousTemplate.trim() : '';
      if (template || anonymousTemplate) {
        perSource[def.key] = { ...(template ? { template } : {}), ...(anonymousTemplate ? { anonymousTemplate } : {}) };
      }
    }
    setConfig('yomikoTemplate', { ...cfg.yomikoTemplate, perSource });
    setConfig('bbsAnonymousName', draftBbsName.trim());
    setOpen(false);
  };

  return (
    <Dialog open={open} onClose={cancel} maxWidth="lg" fullWidth>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        ソース別読み上げテンプレート
        <HelpPopover>
          空欄のソースは既定テンプレートを使います。
          <br />
          <br />
          <strong>プレースホルダ:</strong>
          <br />
          <code>{'{text}'}</code> 本文
          <br />
          <code>{'{name}'}</code> 名前
          <br />
          <code>{'{res}'}</code> レス番号・コメント番号
          <br />
          <br />
          <strong>例:</strong>
          <br />
          ・掲示板: <code>{'レス{res}番さん、{text}'}</code>
          <br />
          ・YouTube: <code>{'{name}さん、{text}'}</code>
          <br />
          <br />
          <strong>匿名用テンプレート:</strong>
          <br />
          匿名コメント (掲示板: デフォルトネームでの書き込み / ニコ生: 184) のときに使うテンプレートです。
          <br />
          空欄なら通常のテンプレートを使います。
          <br />
          <br />
          <strong>デフォルトネーム:</strong>
          <br />
          掲示板のデフォルトネームは SETTING.TXT から自動取得します。
          <br />
          取得できない板を使う場合のみ下部の手動指定を設定してください。
        </HelpPopover>
      </DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'grid', gridTemplateColumns: '110px 1fr 1fr', gap: 1, alignItems: 'start', mt: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 'bold' }}>
            ソース
          </Typography>
          <Typography variant="caption" sx={{ fontWeight: 'bold' }}>
            テンプレート (空欄=既定)
          </Typography>
          <Typography variant="caption" sx={{ fontWeight: 'bold' }}>
            匿名用テンプレート (空欄=通常と同じ)
          </Typography>
          {TEMPLATE_SOURCE_DEFS.map((def) => {
            const row = draft[def.key] ?? { template: '', anonymousTemplate: '' };
            const error = errors[def.key];
            return (
              <React.Fragment key={def.key}>
                <Typography variant="body2" sx={{ pt: 1 }}>
                  {def.label}
                </Typography>
                <TextField
                  size="small"
                  value={row.template}
                  error={!!error.template}
                  helperText={error.template || ' '}
                  onChange={(e) => updateRow(def.key, { template: e.target.value })}
                />
                {def.anonymous ? (
                  <TextField
                    size="small"
                    value={row.anonymousTemplate}
                    error={!!error.anonymousTemplate}
                    helperText={error.anonymousTemplate || ' '}
                    onChange={(e) => updateRow(def.key, { anonymousTemplate: e.target.value })}
                  />
                ) : (
                  <Typography variant="caption" color="text.secondary" sx={{ pt: 1 }}>
                    (匿名の概念なし)
                  </Typography>
                )}
              </React.Fragment>
            );
          })}
        </Box>
        <Box sx={{ mt: 1, maxWidth: 400 }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            掲示板のデフォルトネーム手動指定 (通常は空欄のまま。自動取得できない板でのみ設定)
          </Typography>
          <TextField size="small" fullWidth value={draftBbsName} placeholder="例: 名無しさん" onChange={(e) => setDraftBbsName(e.target.value)} />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={cancel}>キャンセル</Button>
        <Button onClick={submit} variant="contained" disabled={hasInvalid}>
          OK
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const YomikoDictionaryDialog: React.FC = () => {
  const open = useAppStore((s) => s.dictionaryDialogOpen);
  const setOpen = useAppStore((s) => s.setDictionaryDialogOpen);
  const dictionary = useAppStore((s) => s.config.yomikoDictionary);
  const setConfig = useAppStore((s) => s.setConfig);

  const updateEntry = (index: number, patch: { pattern?: string; pronunciation?: string }) => {
    const next = dictionary.map((entry, i) => (i === index ? { ...entry, ...patch } : entry));
    setConfig('yomikoDictionary', next);
  };
  const addEntry = () => setConfig('yomikoDictionary', [...dictionary, { pattern: '', pronunciation: '' }]);
  const removeEntry = (index: number) =>
    setConfig(
      'yomikoDictionary',
      dictionary.filter((_, i) => i !== index),
    );

  return (
    <Dialog open={open} onClose={() => setOpen(false)} maxWidth="md">
      <DialogTitle>読み上げ辞書編集</DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr 40px', gap: 1, alignItems: 'center' }}>
          <Typography variant="caption" sx={{ fontWeight: 'bold' }}>
            置き換え対象(正規表現)
          </Typography>
          <Typography variant="caption" sx={{ fontWeight: 'bold' }}>
            読み方
          </Typography>
          <Box />
          {dictionary.map((entry, i) => (
            <React.Fragment key={i}>
              <TextField size="small" value={entry.pattern} onChange={(e) => updateEntry(i, { pattern: e.target.value })} />
              <TextField size="small" value={entry.pronunciation} onChange={(e) => updateEntry(i, { pronunciation: e.target.value })} />
              <IconButton size="small" onClick={() => removeEntry(i)} aria-label="delete">
                <DeleteIcon fontSize="small" />
              </IconButton>
            </React.Fragment>
          ))}
        </Box>
        <Box sx={{ mt: 1 }}>
          <IconButton size="small" onClick={addEntry} aria-label="add">
            <AddIcon />
          </IconButton>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setOpen(false)} variant="contained">
          閉じる
        </Button>
      </DialogActions>
    </Dialog>
  );
};

/** URL の入力が止まってから声の一覧を取り直すまでの時間 */
const VOICES_RELOAD_DELAY_MS = 1000;

/** OpenAI 互換 TTS (Irodori-TTS-Server など) の設定 */
const OpenAiTtsSettings: React.FC = () => {
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);
  const tts = config.openaiTts;
  const setTts = (patch: Partial<AppConfig['openaiTts']>) => setConfig('openaiTts', { ...tts, ...patch });
  const extraError = parseExtraParams(tts.extraParams).error;
  const [testing, setTesting] = React.useState(false);
  const [testResult, setTestResult] = React.useState<{ ok: boolean; message: string } | null>(null);
  /** サーバーから取得した声の一覧。null は未取得 */
  const [voices, setVoices] = React.useState<string[] | null>(null);
  const [voicesLoading, setVoicesLoading] = React.useState(false);
  const [voicesError, setVoicesError] = React.useState('');

  /** 最後に始めた取得の番号。URL を続けて変えた時などに、古い取得の結果で上書きしないために使う */
  const voicesRequestId = React.useRef(0);

  const loadVoices = async () => {
    const id = ++voicesRequestId.current;
    setVoicesLoading(true);
    try {
      const result = await invokeListOpenAiTtsVoices(useAppStore.getState().config.openaiTts);
      if (id !== voicesRequestId.current) return;
      if (result.ok) {
        setVoices(result.voices);
        setVoicesError('');
      } else {
        setVoices(null);
        setVoicesError(result.message);
      }
    } catch (e) {
      if (id !== voicesRequestId.current) return;
      setVoices(null);
      setVoicesError(String(e));
    } finally {
      if (id === voicesRequestId.current) setVoicesLoading(false);
    }
  };

  // 読み子に使っている時だけ、画面を開いた時に一覧を取りに行く (サーバーを使っていない人に毎回失敗を見せない)
  const inUse = config.typeYomiko === 'openaiTts' || config.typeYomikoStt === 'openaiTts';
  React.useEffect(() => {
    if (inUse) loadVoices();
  }, [inUse]);

  // URL を変えたら、前のサーバーの一覧とエラーを消し、入力が止まってから新しい URL で取り直す
  const isFirstUrl = React.useRef(true);
  React.useEffect(() => {
    if (isFirstUrl.current) {
      // 画面を開いた時の取得は上で行う
      isFirstUrl.current = false;
      return;
    }
    voicesRequestId.current++; // 取得中の古い URL の結果は捨てる
    setVoices(null);
    setVoicesError('');
    // 待っている間も「取得中」と出す
    setVoicesLoading(true);
    const timer = setTimeout(loadVoices, VOICES_RELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [tts.url]);

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await invokeTestOpenAiTts(tts, config.bouyomiVolume));
    } catch (e) {
      setTestResult({ ok: false, message: String(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <SubPanel title="OpenAI互換TTS">
      <Box sx={{ maxWidth: 600 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
            サーバーURL
          </Typography>
          <HelpPopover>
            OpenAI の音声合成API (POST /v1/audio/speech) と同じ形のサーバーにつなぎます。
            <br />
            Irodori-TTS-Server を使う場合は、先にサーバーを起動しておいてください (既定のポートは 8088)。
            <br />
            <br />
            <code>/v1/audio/speech</code> は省略できます。
            <br />
            <br />
            空の場合は http://127.0.0.1:8088 (Irodori-TTS-Server の既定) に接続します。
          </HelpPopover>
        </Box>
        <TextField fullWidth size="small" value={tts.url} placeholder="http://127.0.0.1:8088" onChange={(e) => setTts({ url: e.target.value })} />
        <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
          <Box sx={{ flex: 1 }}>
            {/* 隣の「声」の見出しと高さをそろえて、入力欄の位置を合わせる */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 34 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
                モデル
              </Typography>
              <HelpPopover>
                リクエストの <code>model</code> に渡すモデル名です。
                <br />
                <br />
                空の場合は irodori-tts (Irodori-TTS-Server の既定) を使います。
              </HelpPopover>
            </Box>
            <TextField fullWidth size="small" value={tts.model} placeholder="irodori-tts" onChange={(e) => setTts({ model: e.target.value })} />
          </Box>
          <Box sx={{ flex: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 34 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
                声 (voice)
              </Typography>
              <HelpPopover>
                サーバーから取得した一覧から選べます。一覧に無い名前も直接入力できます。
                <br />
                <br />
                Irodori-TTS-Server では、voices フォルダに置いた参照音声のファイル名 (拡張子なし) と、voices.json でまとめた声が並びます。
                <br />
                <code>none</code> は参照音声を使わない指定で、追加パラメータの <code>voice_caption</code> で声を文章で決めます。
                <br />
                <br />
                空の場合はサーバーの既定の声になります。
              </HelpPopover>
              <IconButton size="small" aria-label="声の一覧を取得" title="声の一覧を取得" onClick={loadVoices} disabled={voicesLoading} sx={{ ml: 'auto' }}>
                <RefreshIcon fontSize="small" />
              </IconButton>
            </Box>
            <Autocomplete
              freeSolo
              size="small"
              // Autocomplete は入力欄の余白を独自に持つため、テーマの TextField (隣の「モデル」) と高さ・文字の位置をそろえる
              sx={{
                '& .MuiOutlinedInput-root.MuiInputBase-sizeSmall': { paddingTop: 0, paddingBottom: 0, paddingLeft: 0 },
                '& .MuiOutlinedInput-root.MuiInputBase-sizeSmall .MuiAutocomplete-input': { paddingTop: '5px', paddingBottom: '5px', paddingLeft: '14px' },
              }}
              options={voices ?? []}
              value={tts.voice || null}
              inputValue={tts.voice}
              onChange={(_, v) => setTts({ voice: v ?? '' })}
              onInputChange={(_, v) => setTts({ voice: v })}
              onOpen={() => {
                if (voices === null && !voicesLoading) loadVoices();
              }}
              loading={voicesLoading}
              loadingText="取得中…"
              noOptionsText="一致する声がありません"
              renderOption={(props, option) => (
                <li {...props} key={option}>
                  {option === 'none' ? 'none (参照音声なし・声を文章で指定)' : option}
                </li>
              )}
              renderInput={(params) => <TextField {...params} placeholder="(サーバーの既定)" />}
            />
            <Typography variant="caption" color={voicesError ? 'error' : 'text.secondary'} sx={{ display: 'block', wordBreak: 'break-all' }}>
              {voicesLoading ? '声の一覧を取得中…' : voicesError ? voicesError : voices ? `(全${voices.length}件)` : ''}
            </Typography>
          </Box>
        </Box>
        <Box sx={{ mt: 1 }}>
          <Typography variant="body2">
            速さ <strong>{tts.speed.toFixed(2)}</strong>
          </Typography>
          <Slider min={0.5} max={2} step={0.05} value={tts.speed} onChange={(_, v) => setTts({ speed: Number(v) })} sx={{ maxWidth: 480 }} />
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
            追加パラメータ (JSON)
          </Typography>
          <HelpPopover>
            リクエストに足すパラメータを JSON で書きます。サーバー独自のオプションに使います。
            <br />
            <br />
            <strong>Irodori-TTS-Server の例 (話し方の指定):</strong>
            <br />
            <code>{'{"irodori": {"style_caption": "丁寧で穏やかな話し方。"}}'}</code>
            <br />
            <br />
            <strong>参照音声なしで声を文章で指定する例:</strong>
            <br />
            <code>{'{"voice": "none", "irodori": {"voice_caption": "落ち着いた低めの女性の声。"}}'}</code>
          </HelpPopover>
        </Box>
        <TextField
          fullWidth
          size="small"
          multiline
          minRows={2}
          value={tts.extraParams}
          placeholder='{"irodori": {"style_caption": "丁寧で穏やかな話し方。"}}'
          error={!!extraError}
          helperText={extraError || ' '}
          onChange={(e) => setTts({ extraParams: e.target.value })}
        />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Button variant="outlined" size="small" disabled={testing || !!extraError} onClick={runTest}>
            {testing ? '合成中…' : 'テスト再生'}
          </Button>
          {testResult && (
            <Typography variant="caption" color={testResult.ok ? 'success.main' : 'error'} sx={{ wordBreak: 'break-all' }}>
              {testResult.message}
            </Typography>
          )}
        </Box>
      </Box>
    </SubPanel>
  );
};

export const Yomiko: React.FC = () => {
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);
  const speakers = useAppStore((s) => s.voicevoxSpeakers);
  const voicevoxStatus = useAppStore((s) => s.status.voicevox);
  const setDictionaryDialogOpen = useAppStore((s) => s.setDictionaryDialogOpen);
  const setYomikoTemplateDialogOpen = useAppStore((s) => s.setYomikoTemplateDialogOpen);

  return (
    <SectionPanel title="読み子設定">
      <SubPanel title="使用する読み子">
        <FormControl sx={{ display: 'block', mb: 1 }}>
          <FormLabel>読み子の種類</FormLabel>
          <RadioGroup row value={config.typeYomiko} onChange={(_, v) => setConfig('typeYomiko', v as YomikoType)}>
            {yomikoOptions.map((opt) => (
              <FormControlLabel key={opt.value} value={opt.value} control={<Radio size="small" />} label={opt.label} />
            ))}
          </RadioGroup>
        </FormControl>

        <FormControl sx={{ display: 'block', mb: 1 }}>
          <FormLabel>音声認識テキスト読み子の種類</FormLabel>
          <RadioGroup row value={config.typeYomikoStt} onChange={(_, v) => setConfig('typeYomikoStt', v as AppConfig['typeYomikoStt'])}>
            {yomikoOptions.map((opt) => (
              <FormControlLabel key={opt.value} value={opt.value} control={<Radio size="small" />} label={opt.label} />
            ))}
          </RadioGroup>
        </FormControl>
      </SubPanel>

      <SubPanel
        title="読み上げ音量"
        help={
          <>
            棒読みちゃん・VOICE VOX・OpenAI互換TTS で共通の音量です。
            <br />
            <br />
            -1 は棒読みちゃん側の設定に従います。VOICE VOX・OpenAI互換TTS では 100 として扱います。
            <br />
            民安★Talk には効きません。
          </>
        }
      >
        <Typography variant="body2">
          音量 <strong>{config.bouyomiVolume}</strong>
        </Typography>
        <Slider min={-1} max={100} value={config.bouyomiVolume} onChange={(_, v) => setConfig('bouyomiVolume', Number(v))} sx={{ maxWidth: 480 }} />
      </SubPanel>

      <SubPanel title="民安★Talk" help={<Box>読み上げ中断機能を効かせたい場合は、民安★Talkの設定の「ただちに再生」をオンにしてください。</Box>}>
        <Box sx={{ maxWidth: 600 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
            ファイルパス
          </Typography>
          <TextField fullWidth size="small" value={config.tamiyasuPath} placeholder="C:\\hogehoge\\fugafuga\\vrx.exe" onChange={(e) => setConfig('tamiyasuPath', e.target.value)} />
        </Box>
      </SubPanel>

      <SubPanel title="棒読みちゃん">
        <Box sx={{ maxWidth: 600 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
            待ち受けポート
          </Typography>
          <TextField
            size="small"
            value={String(config.bouyomiPort)}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              setConfig('bouyomiPort', Number.isNaN(v) ? 0 : v);
            }}
          />
        </Box>
      </SubPanel>

      <SubPanel title="VOICE VOX">
        <Box sx={{ maxWidth: 600 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
              インストールパス
            </Typography>
            <HelpPopover>
              VOICE VOXがインストールされているフォルダを指定します。空の場合は既定のインストール先を調べます。
              <br />
              <br />
              <strong>例:</strong>
              <br />
              <code>{'C:\\Program Files\\VOICEVOX'}</code>
              <br />
              <code>{'C:\\Users\\(ユーザー名)\\AppData\\Local\\Programs\\VOICEVOX'}</code>
              <br />
              ※フォルダ内の vv-engine は自動で探索されるため、指定はVOICEVOXフォルダまでで大丈夫です。
            </HelpPopover>
          </Box>
          <TextField
            fullWidth
            size="small"
            value={config.voicevox.path}
            placeholder="C:\Users\(ユーザー名)\AppData\Local\Programs\VOICEVOX"
            onChange={(e) => setConfig('voicevox', { ...config.voicevox, path: e.target.value })}
          />
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 1 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
              エンジンURL
            </Typography>
            <HelpPopover>
              VOICEVOXへの接続は、まずインストールパスから直接読み込みを試し、できない場合はここで指定したエンジンAPIに接続します。
              <br />
              <br />
              <strong>エンジンAPI接続:</strong>
              <br />
              VOICEVOXアプリを起動しておく必要があります。空の場合は既定 (http://127.0.0.1:50021) に接続します。
              <br />
              <br />
              <strong>互換エンジン:</strong>
              <br />
              AivisSpeech (http://127.0.0.1:10101) など、VOICEVOX互換APIを持つエンジンのURLも指定できます。
            </HelpPopover>
          </Box>
          <TextField
            fullWidth
            size="small"
            value={config.voicevox.engineUrl}
            placeholder="http://127.0.0.1:50021"
            onChange={(e) => setConfig('voicevox', { ...config.voicevox, engineUrl: e.target.value })}
          />
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold', mt: 1 }}>
            話者
          </Typography>
          <TextField
            select
            size="small"
            fullWidth
            value={config.voicevox.speakerAndStyle}
            onChange={(e) => setConfig('voicevox', { ...config.voicevox, speakerAndStyle: e.target.value })}
          >
            {speakers.length === 0 && (
              <MenuItem value="" disabled>
                （読み込み待ち）
              </MenuItem>
            )}
            {speakers.map((opt) => (
              <MenuItem key={opt.value} value={opt.value}>
                {opt.label}
              </MenuItem>
            ))}
          </TextField>
          <Typography variant="caption" color="text.secondary">
            <StatusDot color={getStatusColor(voicevoxStatus, config.typeYomiko === 'voicevox' || config.typeYomikoStt === 'voicevox')} />
            status: {voicevoxStatus}
          </Typography>
        </Box>
      </SubPanel>

      <OpenAiTtsSettings />

      <SubPanel title="読み上げ文の調整">
        <FormControlLabel
          control={<Checkbox checked={config.yomikoReplaceNewline} onChange={(e) => setConfig('yomikoReplaceNewline', e.target.checked)} size="small" />}
          label="読み子に渡す時に改行削除"
        />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <FormControlLabel
            control={<Checkbox checked={config.yomikoOmit.enable} onChange={(e) => setConfig('yomikoOmit', { ...config.yomikoOmit, enable: e.target.checked })} size="small" />}
            label="長文の読み上げを省略する"
          />
          <HelpPopover>
            読み上げるテキストが指定した文字数を超える場合、先頭だけを読んで「以下省略」と読み上げます。
            <br />
            <br />
            文字数は、読み上げテンプレートの展開や読み上げ辞書の置き換えを行った後の、実際に読み子へ渡すテキスト全体で数えます。
          </HelpPopover>
        </Box>
        {config.yomikoOmit.enable && (
          <Box sx={{ ml: 4, mb: 1 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
              省略する文字数
            </Typography>
            <TextField
              size="small"
              value={String(config.yomikoOmit.maxLength)}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                setConfig('yomikoOmit', { ...config.yomikoOmit, maxLength: Number.isNaN(v) ? 0 : v });
              }}
            />
          </Box>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 1 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 'bold' }}>
            読み上げをスキップするレス番号
          </Typography>
          <HelpPopover>
            掲示板・jpnkn の指定したレス番号の読み上げをスキップします。
            <br />
            <br />
            <strong>入力例:</strong>
            <br />
            <code>{'1, 1001'}</code> (カンマ区切りで複数指定)
            <br />
            <br />
            <strong>注意事項:</strong>
            <br />
            チャットウィンドウ・配信画面への表示とレス着信音の動作には影響しません。
          </HelpPopover>
        </Box>
        <Box sx={{ maxWidth: 300 }}>
          <TextField
            size="small"
            fullWidth
            value={config.yomikoSkipResNumbers}
            placeholder="1, 1001"
            error={!!validateSkipResNumbers(config.yomikoSkipResNumbers)}
            helperText={validateSkipResNumbers(config.yomikoSkipResNumbers) || undefined}
            onChange={(e) => setConfig('yomikoSkipResNumbers', e.target.value)}
          />
        </Box>
        <Box sx={{ mt: 1 }}>
          <Button variant="outlined" onClick={() => setDictionaryDialogOpen(true)}>
            読み上げ辞書編集
          </Button>
        </Box>
      </SubPanel>

      <SubPanel
        title="読み上げテンプレート"
        help={
          <>
            読み上げに渡すテキストの形式を指定します。
            <br />
            <br />
            <strong>プレースホルダ:</strong>
            <br />
            <code>{'{text}'}</code> 本文
            <br />
            <code>{'{name}'}</code> 名前
            <br />
            <code>{'{res}'}</code> レス番号・コメント番号
            <br />
            ※値が無いプレースホルダは空になります。
            <br />
            <br />
            <strong>例:</strong>
            <br />・<code>{'{name}さん、{text}'}</code>
            <br />・<code>{'レス{res}番さん、{text}'}</code>
            <br />
            <br />
            <strong>ソース別設定:</strong>
            <br />
            「ソース別に設定」で取得元ごとの上書きと、匿名コメント用テンプレートを指定できます。
          </>
        }
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, maxWidth: 600 }}>
          <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>
            既定
          </Typography>
          <TextField
            size="small"
            fullWidth
            value={config.yomikoTemplate.default}
            error={!!validateTemplate(config.yomikoTemplate.default)}
            helperText={validateTemplate(config.yomikoTemplate.default) || undefined}
            placeholder="{text}"
            onChange={(e) => setConfig('yomikoTemplate', { ...config.yomikoTemplate, default: e.target.value })}
          />
        </Box>
        <Box sx={{ mt: 0.5 }}>
          <Button variant="outlined" onClick={() => setYomikoTemplateDialogOpen(true)}>
            ソース別に設定 ({Object.keys(config.yomikoTemplate.perSource).length} 件)
          </Button>
        </Box>
      </SubPanel>

      <YomikoDictionaryDialog />
      <YomikoTemplateDialog />
    </SectionPanel>
  );
};
