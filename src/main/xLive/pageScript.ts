/**
 * X の配信ページ (非表示のウィンドウで開いたもの) に差し込むスクリプト。
 *
 * X のライブ配信のチャットは公式 API では配信者本人しか読めないため、ふだんのブラウザと同じように
 * 配信ページを開き、チャット欄に追加される行を MutationObserver で読み取る。
 * 読み取ったコメントはページ内にためておき、main プロセスが定期的に drain() で取り出す。
 *
 * 画面の作りに依存する部分 (data-testid など) はこのファイルに集めてある。
 * X の画面が変わってコメントが取れなくなったら、ここを直す。
 *
 * - チャット欄: [data-testid="chatContainer"]。見つからなければ、メッセージ入力欄から上にたどって探す
 * - 1 行: 投稿者のアイコン [data-testid^="UserAvatar-Container-"] を 1 つだけ含む、いちばん外側の要素
 * - 表示名: 行の中のプロフィールへのリンク (a[href^="/"]) の文字のうち @ で始まらないもの
 * - ユーザー名 (@xxx): @ で始まるリンクの文字。無ければアイコンの data-testid の末尾
 * - 本文: 行の中から、リンク・ボタン・アイコン以外の文字 (絵文字の画像は alt) を集めたもの
 */

/** drain() が返す値 */
export type XPageDrainResult = {
  /** チャット欄が見つかっているか */
  hasChat: boolean;
  /** ログインを求める画面になっているか */
  loginRequired: boolean;
  /** 今のページの URL */
  url: string;
  /** 前回の drain() 以降に追加されたコメント */
  comments: XPageComment[];
};

export type XPageComment = {
  /** 表示名 */
  name: string;
  /** ユーザー名 (@ は付けない) */
  screenName: string;
  /** アイコン画像の URL */
  imgUrl: string;
  /** 本文 */
  text: string;
};

/**
 * ページに差し込むスクリプト。何度実行してもよい (2 回目以降は drain() だけ行う)。
 * 実行結果は XPageDrainResult。
 */
export const X_PAGE_SCRIPT = String.raw`(() => {
  if (!window.__unacastX) {
    const AVATAR = "[data-testid^='UserAvatar-Container-']";
    const COMPOSER = "textarea[aria-label='Send a message'], textarea[placeholder='Send a message'], [data-testid='chatComposer'] textarea";
    /** 取り出し待ちのコメント */
    const queue = [];
    /** 読み取り済みの行 */
    const seenRows = new WeakSet();
    /**
     * 最近読んだコメントのキー (ユーザー名|本文)。X が同じ行を描画し直した時に二重に出さないため。
     * 同じ人が同じ文を続けて書いた時も 1 回になるが、数を絞って影響を小さくしている
     */
    const recentKeys = [];
    const RECENT_MAX = 30;
    let container = null;
    let observer = null;
    let scanTimer = null;

    const countAvatars = (el) => (el && el.querySelectorAll ? el.querySelectorAll(AVATAR).length : 0);

    const findContainer = () => {
      const direct = document.querySelector('[data-testid="chatContainer"]');
      if (direct) return direct;
      const composer = document.querySelector(COMPOSER);
      if (!composer) return null;
      let cur = composer.parentElement;
      while (cur && cur !== document.body) {
        if (countAvatars(cur) > 0) return cur;
        cur = cur.parentElement;
      }
      return null;
    };

    /** アイコンから上にたどって、アイコンを 1 つだけ含むいちばん外側の要素を行とみなす */
    const rowOf = (avatar) => {
      let row = avatar;
      let cur = avatar.parentElement;
      while (cur && cur !== container && cur !== document.body) {
        if (countAvatars(cur) !== 1) break;
        if (cur.querySelector(COMPOSER)) break;
        row = cur;
        cur = cur.parentElement;
      }
      return row === avatar ? null : row;
    };

    /** リンク・ボタン・アイコンを除いた文字を集める。絵文字の画像は alt を使う */
    const collectText = (node) => {
      let out = '';
      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) {
          out += child.textContent;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const el = child;
          if (el.matches('a, button, svg, time, ' + AVATAR)) return;
          if (el.tagName === 'IMG') {
            out += el.getAttribute('alt') || '';
            return;
          }
          out += collectText(el);
          if (el.tagName === 'BR') out += '\n';
        }
      });
      return out;
    };

    const parseRow = (row) => {
      const avatar = row.querySelector(AVATAR);
      if (!avatar) return null;
      let name = '';
      let screenName = '';
      row.querySelectorAll("a[href^='/']").forEach((a) => {
        if (a.closest(AVATAR)) return;
        const t = (a.textContent || '').trim();
        if (!t) return;
        if (t.startsWith('@')) {
          if (!screenName) screenName = t.replace(/^@+/, '');
        } else if (!name) {
          name = t;
        }
      });
      if (!screenName) {
        const id = avatar.getAttribute('data-testid') || '';
        screenName = id.replace('UserAvatar-Container-', '');
      }
      if (!name) name = screenName;
      const img = avatar.querySelector('img[src]');
      const imgUrl = img ? img.getAttribute('src') : '';
      const text = collectText(row).replace(/\s+\n/g, '\n').trim();
      if (!text) return null;
      return { name, screenName, imgUrl, text };
    };

    const rememberKey = (key) => {
      recentKeys.push(key);
      if (recentKeys.length > RECENT_MAX) recentKeys.shift();
    };

    /** チャット欄の行を読む。markOnly なら既読にするだけ (開いた時点で表示されていた過去のコメント用) */
    const scan = (markOnly) => {
      if (!container) return;
      container.querySelectorAll(AVATAR).forEach((avatar) => {
        const row = rowOf(avatar);
        if (!row || seenRows.has(row)) return;
        const item = parseRow(row);
        // 本文がまだ描画されていない行は、次の変化の時に読み直す
        if (!item) return;
        seenRows.add(row);
        const key = item.screenName + '|' + item.text;
        if (recentKeys.includes(key)) return;
        rememberKey(key);
        if (!markOnly) queue.push(item);
      });
    };

    const attach = () => {
      const found = findContainer();
      if (found === container) return;
      if (observer) observer.disconnect();
      container = found;
      if (!container) return;
      scan(true);
      observer = new MutationObserver(() => {
        if (scanTimer) return;
        // 行の中身が少し遅れて描画されることがあるので、まとめて少し待ってから読む
        scanTimer = setTimeout(() => {
          scanTimer = null;
          scan(false);
        }, 300);
      });
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    };

    window.__unacastX = {
      drain: () => {
        if (!container || !container.isConnected) {
          container = null;
          attach();
        }
        const loginRequired = !!document.querySelector('[data-testid="loginButton"], a[href="/login"], a[href="/i/flow/login"]') && !container;
        return { hasChat: !!container, loginRequired, url: location.href, comments: queue.splice(0) };
      },
    };
  }
  return window.__unacastX.drain();
})()`;
