/**
 * ブラウザから書き出した Cookie のファイルを読む。
 *
 * 次の 2 つの形式を受け付ける。
 * - cookies.txt (Netscape 形式): 1 行に 1 つ、タブ区切りで「ドメイン・サブドメインも含むか・パス・secure・期限・名前・値」。
 *   先頭が「#HttpOnly_」の行は HttpOnly の Cookie、それ以外の「#」で始まる行と空行は読み飛ばす
 * - JSON: Cookie の配列 (domain・name・value・path・secure・httpOnly・expirationDate などを持つもの)
 */

export type ParsedCookie = {
  /** 先頭の「.」はサブドメインも含むことを表す */
  domain: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** 期限 (UNIX 秒)。セッション Cookie は undefined */
  expirationDate?: number;
};

const parseNetscape = (text: string): ParsedCookie[] => {
  const cookies: ParsedCookie[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#') || !line.trim()) {
      continue;
    }
    const fields = line.split('\t');
    if (fields.length < 7) continue;
    const [domain, includeSubdomains, path, secure, expires, name, ...valueParts] = fields;
    const expiration = Number(expires);
    cookies.push({
      domain: includeSubdomains.toUpperCase() === 'TRUE' && !domain.startsWith('.') ? `.${domain}` : domain,
      name,
      value: valueParts.join('\t'),
      path: path || '/',
      secure: secure.toUpperCase() === 'TRUE',
      httpOnly,
      expirationDate: Number.isFinite(expiration) && expiration > 0 ? expiration : undefined,
    });
  }
  return cookies;
};

const parseJson = (text: string): ParsedCookie[] => {
  const data: unknown = JSON.parse(text);
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { cookies?: unknown }).cookies)
      ? (data as { cookies: unknown[] }).cookies
      : [];
  const cookies: ParsedCookie[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (typeof c.domain !== 'string' || typeof c.name !== 'string' || typeof c.value !== 'string') continue;
    const expiration = Number(c.expirationDate ?? c.expires);
    cookies.push({
      domain: c.hostOnly === false && !c.domain.startsWith('.') ? `.${c.domain}` : c.domain,
      name: c.name,
      value: c.value,
      path: typeof c.path === 'string' && c.path ? c.path : '/',
      secure: c.secure === true,
      httpOnly: c.httpOnly === true,
      expirationDate: Number.isFinite(expiration) && expiration > 0 ? expiration : undefined,
    });
  }
  return cookies;
};

/** Cookie のファイルの中身を読む。形式が分からない・1 つも読めない時は空の配列 */
export const parseCookieFile = (text: string): ParsedCookie[] => {
  // 先頭の BOM (U+FEFF) を除く
  const trimmed = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return parseJson(trimmed);
    } catch {
      return [];
    }
  }
  return parseNetscape(trimmed);
};

/** そのドメインの Cookie か (youtube.com なら youtube.com と、その下の www.youtube.com など) */
export const isCookieOf = (cookie: ParsedCookie, site: string) => {
  const host = cookie.domain.replace(/^\./, '').toLowerCase();
  return host === site || host.endsWith(`.${site}`);
};
