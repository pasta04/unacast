/**
 * ログ (electron-log が書く main.log) を読んで絞り込む。MCP サーバーの get_logs から使う。
 *
 * 1 件は「[2026-12-01 23:47:05.210] [info]  (mcpServer)  本文」の形で、オブジェクトなどを出した時は
 * 次の行から先頭に日時の無い行が続く (それも同じ 1 件として扱う)。
 */
import fs from 'node:fs';

export const LOG_LEVELS = ['error', 'warn', 'info', 'verbose', 'debug', 'silly'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogEntry = {
  /** 書いた時刻 (この PC の時刻。"2026-12-01 23:47:05.210") */
  time: string;
  level: string;
  /** 部品の名前 (例: Youtube-chat, remoteControl)。無いこともある */
  scope?: string;
  text: string;
};

export type LogFilter = {
  /** この重さ以上だけ (error が一番重い) */
  level?: LogLevel;
  /** 部品の名前に含まれる文字 (大文字小文字は区別しない) */
  scope?: string;
  /** 本文に含まれる文字 (大文字小文字は区別しない) */
  contains?: string;
  /** この時刻以降だけ */
  since?: Date;
  /** 新しい方から最大何件 */
  limit: number;
};

const ENTRY_HEAD = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\] \[(\w+)\]\s*(?:\(([^)]*)\))?\s?(.*)$/;

/** ログの文字列を 1 件ずつに分ける */
export const parseLog = (content: string): LogEntry[] => {
  const entries: LogEntry[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = ENTRY_HEAD.exec(line);
    if (m) {
      entries.push({ time: m[1], level: m[2], ...(m[3] ? { scope: m[3] } : {}), text: m[4].trimStart() });
    } else if (entries.length > 0 && line !== '') {
      // 前の 1 件の続き (オブジェクトを出した時など)
      entries[entries.length - 1].text += `\n${line}`;
    }
  }
  return entries;
};

/** ログの時刻 (この PC の時刻) を Date にする */
export const entryDate = (entry: LogEntry) => new Date(entry.time.replace(' ', 'T'));

const levelRank = (level: string) => {
  const i = (LOG_LEVELS as readonly string[]).indexOf(level);
  return i < 0 ? LOG_LEVELS.length : i;
};

/** 条件で絞り込み、新しい方から limit 件を古い順に返す */
export const filterLog = (entries: LogEntry[], filter: LogFilter): LogEntry[] => {
  const scope = filter.scope?.toLowerCase();
  const contains = filter.contains?.toLowerCase();
  const result = entries.filter(
    (e) =>
      (!filter.level || levelRank(e.level) <= levelRank(filter.level)) &&
      (!scope || (e.scope ?? '').toLowerCase().includes(scope)) &&
      (!contains || e.text.toLowerCase().includes(contains)) &&
      (!filter.since || entryDate(e) >= filter.since),
  );
  return result.slice(-filter.limit);
};

/** 1 件を 1 行 (続きの行があれば改行付き) の文字列にする */
export const formatEntry = (e: LogEntry) => `[${e.time}] [${e.level}]${e.scope ? ` (${e.scope})` : ''} ${e.text}`;

/** 回った古いログ (main.old.log) の場所 */
export const oldLogPath = (path: string) => path.replace(/\.log$/, '.old.log');

/** ログファイルを読む (無ければ空) */
export const readLogFile = (path: string): string => {
  try {
    return fs.readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};
