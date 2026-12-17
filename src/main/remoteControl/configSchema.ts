/**
 * 設定 (config) の全項目の説明と、外部 (MCP サーバー・Stream Deck) から設定を変える時の確かめ。
 *
 * 項目ごとに型・取りうる値・範囲・説明・反映のタイミングを持つ。外部から渡された変更をここで確かめてから反映し、
 * MCP の get_config では説明としてそのまま見せる (エージェントが自然言語の指示から設定値を組み立てられるように)。
 * main・renderer のどちらからも使うため、electron などに依存しない純粋な関数だけにすること。
 *
 * 設定を増やした時は、ここにも足すこと (トップレベルの項目は型で漏れを検出する。入れ子の漏れはテストで確かめる)。
 */

/**
 * 反映のタイミング。
 * - immediate: 変えるとすぐ (設定画面の「適用」と同じ)
 * - serverStart: 次にサーバーを起動した時 (起動時にだけ読む項目)
 * - serverStopped: サーバーの停止中だけ変えられる。配信画面に影響するため、設定画面で起動中に変えられないようにしている項目。
 *   外部からの変更も、起動中は断る (設定画面の disabled={isServerRunning} と合わせること)
 */
export type ConfigApplies = 'immediate' | 'serverStart' | 'serverStopped';

type Common = {
  /** 説明 (日本語) */
  description: string;
  applies?: ConfigApplies;
};

export type ConfigSchema =
  | (Common & { type: 'string'; enum?: readonly string[] })
  | (Common & { type: 'number'; integer?: boolean; min?: number; max?: number; enum?: readonly number[]; nullable?: boolean })
  | (Common & { type: 'boolean' })
  /** 決まった項目を持つオブジェクト。optional の項目は省略できる (配列の要素の時) */
  | (Common & { type: 'object'; properties: Record<string, ConfigSchema>; optional?: readonly string[] })
  /** keys の中から好きな項目だけを持つオブジェクト (取得先ごとの設定など) */
  | (Common & { type: 'record'; keys: readonly string[]; value: ConfigSchema })
  /** 配列。変える時は配列ごと置き換える */
  | (Common & { type: 'array'; items: ConfigSchema });

const SOURCES = ['bbs', 'jpnkn', 'youtube', 'twitch', 'niconico', 'twitcasting', 'stt', 'external'] as const;
const YOMIKO_TYPES = ['none', 'tamiyasu', 'bouyomi', 'voicevox', 'openaiTts'] as const;
const PORT = { type: 'number', integer: true, min: 1, max: 65535 } as const;

/** 設定の全項目 (トップレベルの項目は AppConfig と同じ) */
export const configSchema = {
  // --- レス・コメント取得先
  url: { type: 'string', description: '読み込む掲示板のスレッド URL (例: https://jbbs.shitaraba.net/bbs/read.cgi/game/12345/1234567890/)。空なら掲示板は読まない' },
  resNumber: { type: 'string', description: '掲示板を読み始めるレス番号。空なら最新のレスから', applies: 'serverStart' },
  jpnknFastBoardId: { type: 'string', description: 'jpnkn Fast インターフェースの板 ID。空なら使わない', applies: 'serverStopped' },
  youtubeId: { type: 'string', description: 'YouTube のチャンネル ID (UC で始まる)。配信中のライブを探してコメントを取得する。空なら使わない', applies: 'serverStopped' },
  youtubeLiveId: { type: 'string', description: 'YouTube の配信 (動画) ID。チャンネル ID より優先する。空なら使わない', applies: 'serverStopped' },
  youtubeFetchMethod: {
    type: 'string',
    enum: ['page', 'api'],
    description:
      'YouTube のコメントの取得方法。page: 配信ページから取得する (既定。ボット確認を求められることがある)。api: YouTube Data API で取得する (ボット確認は起きない。利用者が設定画面で API キーを登録している必要がある。API キーは MCP からは見えず、変えられない)',
    applies: 'serverStopped',
  },
  youtubeApiInterval: {
    type: 'number',
    min: 5,
    max: 120,
    description: 'YouTube Data API でコメントを取得する間隔 (秒)。1 回 5 ユニットを使い、既定の割り当て (1 日 10,000) で取り続けられる時間は 10 秒で約 5.5 時間、20 秒で約 11 時間',
    applies: 'serverStopped',
  },
  twitchId: { type: 'string', description: 'Twitch のユーザー ID (チャンネル名)。空なら使わない', applies: 'serverStopped' },
  niconicoId: { type: 'string', description: 'ニコニコ生放送のユーザー ID・コミュニティ ID など。空なら使わない', applies: 'serverStopped' },
  twitcastingId: { type: 'string', description: 'ツイキャスのユーザー ID。空なら使わない', applies: 'serverStopped' },
  sherpaStt: {
    type: 'object',
    description: 'ローカル音声認識 (マイクの声をコメントとして出す)',
    applies: 'serverStart',
    properties: {
      enable: { type: 'boolean', description: '音声認識を使う', applies: 'serverStopped' },
      name: { type: 'string', description: '音声認識のコメントに出す名前', applies: 'serverStopped' },
      inputDevice: { type: 'string', description: 'マイクのデバイス ID ("default" は既定のマイク)' },
    },
  },
  external: {
    type: 'object',
    description: '外部入力 (REST API・WebSocket・MCP の post_comment) でコメントを受け付ける設定',
    properties: {
      enabled: { type: 'boolean', description: '外部入力のコメントを受け付ける' },
      iconDir: { type: 'string', description: '外部入力のコメントのアイコン画像のフォルダ' },
    },
  },

  // --- 掲示板の取得
  interval: { type: 'number', min: 1, description: '掲示板を読み直す間隔 (秒)' },
  moveThread: { type: 'boolean', description: 'スレが埋まったら次スレへ自動で移る' },
  autoCreateThread: {
    type: 'object',
    description: '自動スレ立て (レス数が閾値に達したら次スレを作る。掲示板へ書き込む)',
    properties: {
      enable: { type: 'boolean', description: '自動スレ立てを使う' },
      resThreshold: { type: 'number', integer: true, min: 1, description: '次スレを作るレス数' },
    },
  },
  notifyThreadResLimit: { type: 'number', integer: true, min: 0, description: 'スレのレス数がこの値を超えたら通知する。0 なら通知しない' },
  notifyThreadConnectionErrorLimit: { type: 'number', min: 0, description: '取得先の通信エラーがこの秒数続いたら通知する。0 なら通知しない' },
  bbsAnonymousName: { type: 'string', description: '掲示板の匿名判定に使う名無しの名前。通常は空 (板の設定から自動で取る)' },

  // --- 表示
  port: { ...PORT, description: '配信画面 (OBS のブラウザソースなど) の待ち受けポート', applies: 'serverStopped' },
  initMessage: { type: 'string', description: '配信画面に最初に出すテキスト' },
  dispType: { type: 'number', enum: [0, 1], description: 'コメントの表示方法。0: チャット風 (流れる), 1: SpeechCast 風 (1件ずつ表示)', applies: 'serverStopped' },
  dispNumber: { type: 'number', integer: true, min: 1, nullable: true, description: '配信画面に残すコメントの数。null なら制限しない' },
  dispSort: { type: 'boolean', description: 'コメントの表示順。true: 新着が下, false: 新着が上', applies: 'serverStopped' },
  minDisplayTime: { type: 'number', min: 0, description: 'SpeechCast 風の時、1件を表示しておく最短の秒数' },
  commentProcessType: { type: 'number', enum: [0, 1], description: 'コメントの処理方法。0: 新着を優先, 1: 1件ずつ順に処理' },
  newLine: { type: 'boolean', description: '名前と本文を改行で分ける' },
  showIcon: { type: 'boolean', description: 'アイコンを表示する' },
  showNumber: { type: 'boolean', description: 'レス番号を表示する' },
  showName: { type: 'boolean', description: '名前を表示する' },
  showTime: { type: 'boolean', description: '時刻を表示する' },
  wordBreak: { type: 'boolean', description: '横幅を超えた時に自動で改行する', applies: 'serverStopped' },
  thumbnail: { type: 'number', enum: [0, 1, 2], description: '画像 URL のサムネイル。0: 表示しない, 1: チャットウィンドウだけ, 2: チャットウィンドウと配信画面' },
  hideImgUrl: { type: 'boolean', description: '画像の URL を本文から隠す' },
  emoteAnimation: { type: 'boolean', description: 'Twitch のエモートを動かす' },
  emoteSize: { type: 'number', enum: [1, 2, 3], description: 'Twitch のエモートの大きさ (1〜3)' },
  iconDirBbs: { type: 'string', description: '掲示板のコメントのアイコン画像のフォルダ (中の画像からランダムに使う)。空なら既定のアイコン', applies: 'serverStopped' },
  iconDirYoutube: { type: 'string', description: 'YouTube のコメントのアイコン画像のフォルダ。空なら投稿者のアイコン', applies: 'serverStopped' },
  iconDirTwitch: { type: 'string', description: 'Twitch のコメントのアイコン画像のフォルダ。空なら既定のアイコン', applies: 'serverStopped' },
  iconDirNiconico: { type: 'string', description: 'ニコ生のコメントのアイコン画像のフォルダ。空なら既定のアイコン', applies: 'serverStopped' },
  iconDirTwitcasting: { type: 'string', description: 'ツイキャスのコメントのアイコン画像のフォルダ。空なら投稿者のアイコン', applies: 'serverStopped' },
  iconDirStt: { type: 'string', description: '音声認識のコメントのアイコン画像のフォルダ。空なら既定のアイコン', applies: 'serverStopped' },
  sourceFilter: {
    type: 'object',
    description: '取得先ごとの出力先',
    properties: {
      broadcast: {
        type: 'record',
        keys: SOURCES,
        value: { type: 'boolean', description: '配信画面に表示する (false で配信画面に出さない。チャットウィンドウには出る)' },
        description: '取得先ごとに、配信画面に表示するか (bbs, jpnkn, youtube, twitch, niconico, twitcasting, stt, external)',
      },
    },
  },
  chatWindowCss: {
    type: 'string',
    description:
      'チャットウィンドウに加える CSS (チャットウィンドウの見た目を変える。配信画面には効かない)。主なセレクタ: body (全体の背景・既定の文字), .list-item (コメント1件), .res (本文), .name (名前), .resNumber (レス番), .date (時刻), .icon-block (アイコン), .url (URL), .img (サムネイル画像), .aares (AA), .ng-mark (NG マーク)。背景は body の background-color で変える。半透明にして後ろを透かすには、set_chat_window_mode で frameless (枠なし・背景透過) も true にする',
  },

  // --- 着信音
  sePath: { type: 'string', description: '着信音 (.wav) を置いたフォルダのパス (中の .wav からランダムに鳴らす)' },
  playSe: { type: 'boolean', description: 'コメントを受信した時に着信音を鳴らす' },
  playSeStt: { type: 'boolean', description: '音声認識のコメントでも着信音を鳴らす' },
  playSeVolume: { type: 'number', min: 0, max: 100, description: '着信音の音量 (0〜100)' },
  audioOutputDevices: {
    type: 'array',
    items: { type: 'string', description: '出力デバイスの ID ("default" は既定のデバイス)' },
    description: '着信音を鳴らす出力デバイスの ID の一覧',
  },

  // --- 読み上げ
  typeYomiko: {
    type: 'string',
    enum: YOMIKO_TYPES,
    description:
      '読み上げに使う読み子。none: 読み上げない, tamiyasu: 民安★Talk, bouyomi: 棒読みちゃん, voicevox: VOICEVOX (VOICEVOX につながったかは get_status の voicevox で分かる), openaiTts: OpenAI 互換 TTS (Irodori-TTS-Server など。設定は openaiTts)',
  },
  typeYomikoStt: { type: 'string', enum: YOMIKO_TYPES, description: '音声認識のコメントの読み子 (値は typeYomiko と同じ)' },
  tamiyasuPath: { type: 'string', description: '民安★Talk の実行ファイルのパス' },
  bouyomiPort: { ...PORT, description: '棒読みちゃんの待ち受けポート' },
  bouyomiVolume: {
    type: 'number',
    min: -1,
    max: 100,
    description: '読み上げの音量 (0〜100。-1 は棒読みちゃん側の設定に従う)。棒読みちゃん・VOICEVOX に効く (OpenAI 互換 TTS は openaiTts.volume)',
  },
  voicevox: {
    type: 'object',
    description: 'VOICEVOX の設定',
    properties: {
      path: { type: 'string', description: 'VOICEVOX CORE のフォルダのパス' },
      engineUrl: { type: 'string', description: 'VOICEVOX エンジンの URL。空なら http://127.0.0.1:50021 (CORE を読めない時に使う)' },
      speakerAndStyle: {
        type: 'string',
        description:
          '話者とスタイル。話者名とスタイル名を、半角の \\ 1 つで区切る (例: ずんだもん\\ノーマル)。選べる値は get_voicevox_speakers で分かる。一覧に無い名前にすると、先頭の話者・スタイルで読み上げる',
      },
    },
  },
  openaiTts: {
    type: 'object',
    description: 'OpenAI 互換 TTS (POST /v1/audio/speech) の設定。Irodori-TTS-Server などにつなぐ',
    properties: {
      url: { type: 'string', description: 'サーバーの URL。空なら http://127.0.0.1:8088 (Irodori-TTS-Server の既定)。/v1/audio/speech は省略できる' },
      model: { type: 'string', description: 'モデル名。空なら irodori-tts' },
      voice: {
        type: 'string',
        description: '声 (voice)。Irodori-TTS-Server では voices フォルダの音声のファイル名 (拡張子なし)。空ならサーバーの既定の声。選べる値は get_openai_tts_voices で分かる',
      },
      speed: { type: 'number', min: 0.25, max: 4, description: '話す速さ (1.0 が標準)' },
      volume: { type: 'number', min: 0, max: 100, description: '読み上げの音量 (0〜100)。棒読みちゃん・VOICEVOX の bouyomiVolume とは別' },
      extraParams: {
        type: 'string',
        description: 'リクエストに足す追加パラメータ (JSON オブジェクトの文字列)。例: {"irodori": {"style_caption": "丁寧で穏やかな話し方。"}}',
      },
    },
  },
  yomikoReplaceNewline: { type: 'boolean', description: '読み子に渡す時に改行を置き換える' },
  yomikoSkipResNumbers: { type: 'string', description: '読み上げないレス番号 (例: "1, 1001")。掲示板・jpnkn が対象' },
  yomikoOmit: {
    type: 'object',
    description: '長いコメントの読み上げの省略',
    properties: {
      enable: { type: 'boolean', description: '省略を使う' },
      maxLength: { type: 'number', integer: true, min: 1, description: 'この文字数を超えたら、続きを「以下省略」にする' },
    },
  },
  yomikoTemplate: {
    type: 'object',
    description: '読み上げる文の形 ({text}: 本文, {name}: 名前, {res}: レス番号)',
    properties: {
      default: { type: 'string', description: '全取得先で使う形 (既定 "{text}")' },
      perSource: {
        type: 'record',
        keys: SOURCES,
        value: {
          type: 'object',
          description: 'その取得先だけの形',
          optional: ['template', 'anonymousTemplate'],
          properties: {
            template: { type: 'string', description: 'その取得先の形' },
            anonymousTemplate: { type: 'string', description: '匿名 (名無し・184) のコメントの形' },
          },
        },
        description: '取得先ごとの形 (無い取得先は default を使う)',
      },
    },
  },
  yomikoDictionary: {
    type: 'array',
    description: '読み上げの辞書 (正規表現に当てはまる部分を読みに置き換える)。変える時は一覧ごと置き換える',
    items: {
      type: 'object',
      description: '辞書の 1 項目',
      properties: {
        pattern: { type: 'string', description: '置き換える部分の正規表現' },
        pronunciation: { type: 'string', description: '読み' },
      },
    },
  },
  aamode: {
    type: 'object',
    description: 'AA (アスキーアート) の判定',
    properties: {
      enable: { type: 'boolean', description: 'AA の判定を使う' },
      condition: {
        type: 'object',
        description: 'AA とみなす条件',
        properties: {
          length: { type: 'number', integer: true, min: 1, description: 'この文字数以上で、words のどれかを含んだら AA とみなす' },
          words: { type: 'array', items: { type: 'string', description: 'AA に使われる文字' }, description: 'AA に使われる文字の一覧' },
        },
      },
      speakWord: { type: 'string', description: 'AA の代わりに読み上げる言葉' },
    },
  },
  ngWords: {
    type: 'array',
    description: 'NG ワード (当てはまるコメントは配信画面・読み上げ・着信音に出さない)。変える時は一覧ごと置き換える',
    items: {
      type: 'object',
      description: 'NG ワードの 1 項目',
      properties: {
        word: { type: 'string', description: 'NG にする文字列 (matchType が regexp なら正規表現)' },
        matchType: { type: 'string', enum: ['include', 'regexp'], description: 'include: 部分一致, regexp: 正規表現' },
        multiline: { type: 'boolean', description: 'true: 複数行をまとめて判定, false: 1 行ずつ判定' },
        target: { type: 'string', enum: ['text', 'name'], description: 'text: 本文, name: 名前' },
        source: { type: 'string', enum: ['all', ...SOURCES], description: '対象の取得先 (all: すべて)' },
        displayType: { type: 'string', enum: ['normal', 'transparent'], description: 'チャットウィンドウでの扱い。normal: NG マーク付きで出す, transparent: 出さない' },
      },
    },
  },

  // --- 翻訳
  translate: {
    type: 'object',
    description: 'レスの翻訳 (実験的)',
    properties: {
      enable: { type: 'boolean', description: '翻訳を使う', applies: 'serverStart' },
      targetLang: { type: 'string', enum: ['ja', 'en'], description: '翻訳先の言語' },
    },
  },
} satisfies Record<keyof (typeof globalThis)['config'], ConfigSchema>;

/** 設定の項目名 */
export type ConfigKey = keyof typeof configSchema;

/**
 * 一覧にある項目だけを取り出す。
 * 保存された設定には、今は使っていない昔の項目 (API キーを含む azureStt など) が残っていることがあるので、
 * エージェントに見せる時やログに書く時はこれを通す
 */
export const pickKnownConfig = (config: object): Record<string, unknown> => Object.fromEntries(Object.entries(config).filter(([key]) => Object.hasOwn(configSchema, key)));

/** 確かめの結果 */
export type ConfigPatchResult =
  | {
      ok: true;
      /** 反映するトップレベルの項目と値 (入れ子の項目は今の値と合わせたもの) */
      patch: Record<string, unknown>;
      /** 変わった項目 (入れ子は "voicevox.path" のように書く) */
      changed: string[];
      /** 変わった項目のうち、次のサーバー起動で反映されるもの */
      serverStart: string[];
    }
  | { ok: false; errors: string[] };

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown) => JSON.stringify(v);

/**
 * 値を確かめ、今の値 (current) に合わせた新しい値を返す。
 * object・record は渡された項目だけを変え、array は丸ごと置き換える
 */
const validateValue = (
  schema: ConfigSchema,
  value: unknown,
  current: unknown,
  path: string,
  errors: string[],
  ctx: { changed: string[]; serverStart: string[]; locked: string[] },
  applies: ConfigApplies,
  whole: boolean,
): unknown => {
  const effective = schema.applies ?? applies;
  const mark = (p: string) => {
    ctx.changed.push(p);
    if (effective === 'serverStart') ctx.serverStart.push(p);
    if (effective === 'serverStopped') ctx.locked.push(p);
  };
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') {
        errors.push(`${path}: 文字列にしてください (${show(value)})`);
        return current;
      }
      if (schema.enum && !schema.enum.includes(value)) {
        errors.push(`${path}: ${schema.enum.map(show).join(', ')} のどれかにしてください (${show(value)})`);
        return current;
      }
      if (value !== current) mark(path);
      return value;
    case 'number':
      if (value === null && schema.nullable) {
        if (current !== null && !Number.isNaN(current)) mark(path);
        return null;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${path}: 数値にしてください${schema.nullable ? ' (制限しない時は null)' : ''} (${show(value)})`);
        return current;
      }
      if (schema.enum && !schema.enum.includes(value)) {
        errors.push(`${path}: ${schema.enum.join(', ')} のどれかにしてください (${value})`);
        return current;
      }
      if (schema.integer && !Number.isInteger(value)) {
        errors.push(`${path}: 整数にしてください (${value})`);
        return current;
      }
      if ((schema.min !== undefined && value < schema.min) || (schema.max !== undefined && value > schema.max)) {
        errors.push(`${path}: ${schema.min ?? ''}〜${schema.max ?? ''} の範囲にしてください (${value})`);
        return current;
      }
      if (value !== current) mark(path);
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') {
        errors.push(`${path}: true か false にしてください (${show(value)})`);
        return current;
      }
      if (value !== current) mark(path);
      return value;
    case 'object': {
      if (!isPlainObject(value)) {
        errors.push(`${path}: オブジェクトにしてください (${show(value)})`);
        return current;
      }
      const base = isPlainObject(current) ? current : {};
      const next: Record<string, unknown> = whole ? {} : { ...base };
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) errors.push(`${path}.${key}: そのような項目はありません (使える項目: ${Object.keys(schema.properties).join(', ')})`);
      }
      for (const [key, child] of Object.entries(schema.properties)) {
        if (key in value) {
          next[key] = validateValue(child, value[key], base[key], `${path}.${key}`, errors, ctx, effective, whole);
        } else if (whole && !schema.optional?.includes(key)) {
          errors.push(`${path}.${key}: 必要な項目です`);
        }
      }
      return next;
    }
    case 'record': {
      if (!isPlainObject(value)) {
        errors.push(`${path}: オブジェクトにしてください (${show(value)})`);
        return current;
      }
      const base = isPlainObject(current) ? current : {};
      const next: Record<string, unknown> = { ...base };
      for (const [key, v] of Object.entries(value)) {
        if (!schema.keys.includes(key)) {
          errors.push(`${path}.${key}: そのような項目はありません (使える項目: ${schema.keys.join(', ')})`);
          continue;
        }
        next[key] = validateValue(schema.value, v, base[key], `${path}.${key}`, errors, ctx, effective, false);
      }
      return next;
    }
    case 'array': {
      if (!Array.isArray(value)) {
        errors.push(`${path}: 配列にしてください (${show(value)})`);
        return current;
      }
      // 要素ごとの変化は数えず、配列が変わったかだけを見る
      const itemCtx = { changed: [], serverStart: [], locked: [] };
      const next = value.map((item, i) => validateValue(schema.items, item, undefined, `${path}[${i}]`, errors, itemCtx, effective, true));
      if (JSON.stringify(next) !== JSON.stringify(current)) mark(path);
      return next;
    }
  }
};

/**
 * 外部から渡された設定の変更 (トップレベルの項目 → 値。入れ子の項目は変える部分だけでよい) を確かめる。
 * どれか 1 つでも不正なら、何も変えずに理由を返す。
 * serverRunning なら、サーバーの停止中だけ変えられる項目 (serverStopped) の変更も断る
 */
export const validateConfigPatch = (input: unknown, current: Record<string, unknown>, serverRunning = false): ConfigPatchResult => {
  if (!isPlainObject(input)) return { ok: false, errors: ['変更は {"項目名": 値} の形のオブジェクトにしてください'] };
  const errors: string[] = [];
  const ctx = { changed: [] as string[], serverStart: [] as string[], locked: [] as string[] };
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const schema = (configSchema as Record<string, ConfigSchema>)[key];
    if (!schema) {
      errors.push(`${key}: そのような設定項目はありません`);
      continue;
    }
    patch[key] = validateValue(schema, value, current[key], key, errors, ctx, 'immediate', false);
  }
  if (serverRunning && ctx.locked.length > 0) {
    errors.push(
      `${ctx.locked.join(', ')}: サーバーの起動中は変えられません (配信画面に影響するため)。サーバーを止めてから変えてください。止めると配信画面へのコメントの表示も止まります`,
    );
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, patch, changed: ctx.changed, serverStart: ctx.serverStart };
};

/** 説明の一覧の 1 行 (エージェントに見せる) */
export type ConfigFieldDoc = {
  path: string;
  type: string;
  description: string;
  enum?: readonly (string | number)[];
  min?: number;
  max?: number;
  nullable?: boolean;
  applies: ConfigApplies;
};

/** 全項目の説明を、"voicevox.path" や "ngWords[].word" のような道筋ごとに平らに並べる */
export const describeConfig = (): ConfigFieldDoc[] => {
  const docs: ConfigFieldDoc[] = [];
  const walk = (schema: ConfigSchema, path: string, applies: ConfigApplies) => {
    const effective = schema.applies ?? applies;
    const doc: ConfigFieldDoc = { path, type: schema.type, description: schema.description, applies: effective };
    if ((schema.type === 'string' || schema.type === 'number') && schema.enum) doc.enum = schema.enum;
    if (schema.type === 'number') {
      if (schema.min !== undefined) doc.min = schema.min;
      if (schema.max !== undefined) doc.max = schema.max;
      if (schema.nullable) doc.nullable = true;
    }
    docs.push(doc);
    if (schema.type === 'object') for (const [key, child] of Object.entries(schema.properties)) walk(child, `${path}.${key}`, effective);
    if (schema.type === 'record') walk(schema.value, `${path}.<${schema.keys.join('|')}>`, effective);
    if (schema.type === 'array') walk(schema.items, `${path}[]`, effective);
  };
  for (const [key, schema] of Object.entries(configSchema as Record<string, ConfigSchema>)) walk(schema, key, 'immediate');
  return docs;
};
