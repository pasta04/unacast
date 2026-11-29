import { action, type Action, type DialDownEvent, type DialRotateEvent, type TouchTapEvent, type WillAppearEvent, type WillDisappearEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { commentsSegmentUrl, DEFAULT_COMMENT_FONT_SIZE, type CommentsCanvas } from '../commentsRender';
import { emoteImage, onEmoteImageSettled } from '../emoteImages';
import { UnacastAction } from './base';

type Settings = Record<string, never>;

/**
 * コメント表示 (Stream Deck + のタッチスクリーン)。チャットウィンドウと同じコメントを出す。
 * 同じデバイスに複数並べると、左から順に 1 枚の広いコメント欄として使う。
 * 回すと過去のコメントをさかのぼり、押す・タッチすると最新に戻る。
 */
@action({ UUID: 'com.pasta04.unacast.comments' })
export class CommentsAction extends UnacastAction<Settings> {
  protected readonly title = 'コメント';
  /** ダイヤルごとの、デバイスと列 */
  private readonly placement = new Map<string, { device: string; column: number }>();
  /** デバイスごとの、何件さかのぼっているか */
  private readonly scrollBack = new Map<string, number>();
  /** ダイヤルごとの、最後に送った絵 */
  private readonly lastCanvas = new Map<string, string>();
  /**
   * コメントの文字の大きさ。並べたダイヤルは 1 枚のコメント欄としてつながるので、
   * ダイヤルごとではなく全コメント表示で共通の設定 (グローバル設定) に持つ
   */
  private fontSize = DEFAULT_COMMENT_FONT_SIZE;

  constructor() {
    super();
    client.subscribeComments((added, reset) => {
      // さかのぼって見ている時は、新しいコメントが来ても同じコメントを見続けられるようにずらす
      for (const [device, back] of this.scrollBack) {
        this.scrollBack.set(device, reset ? 0 : back > 0 ? Math.min(back + added, Math.max(0, client.comments.length - 1)) : 0);
      }
      this.renderAll();
    });
    // エモートの画像が取れたら (取れなかった時も)、描き直す
    onEmoteImageSettled(() => this.renderAll());
  }

  /** 文字の大きさを変えて、全部描き直す */
  setFontSize(fontSize: number) {
    if (fontSize === this.fontSize) return;
    this.fontSize = fontSize;
    this.renderAll();
  }

  override async onWillAppear(ev: WillAppearEvent<Settings>) {
    const coordinates = 'coordinates' in ev.payload ? ev.payload.coordinates : undefined;
    this.placement.set(ev.action.id, { device: ev.action.device.id, column: coordinates?.column ?? 0 });
    this.lastCanvas.delete(ev.action.id);
    await super.onWillAppear(ev);
    if (ev.action.isDial()) await ev.action.setTriggerDescription({ rotate: 'コメントをさかのぼる', push: '最新に戻る', touch: '最新に戻る' });
    // 並びが変わったので、同じデバイスのほかのダイヤルも描き直す
    this.renderAll();
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>) {
    super.onWillDisappear(ev);
    this.placement.delete(ev.action.id);
    this.lastCanvas.delete(ev.action.id);
    this.renderAll();
  }

  protected override async render(action: Action<Settings>): Promise<void> {
    if (!action.isDial()) return;
    const place = this.placement.get(action.id);
    if (!place) return;
    // 同じデバイスに置いたコメント表示を、左から順に並べる
    const group = [...this.placement.entries()].filter(([, p]) => p.device === place.device).sort((a, b) => a[1].column - b[1].column);
    const index = group.findIndex(([id]) => id === action.id);
    const canvas: CommentsCanvas = {
      comments: client.comments,
      scrollBack: this.scrollBack.get(place.device) ?? 0,
      offlineText: client.connection === 'connected' ? undefined : client.connection === 'incompatible' ? 'unacast と版が違います' : 'unacast 未接続',
      fontSize: this.fontSize,
      // 古い unacast は表示順を送ってこないので、その時は最新を下にする
      newestOnTop: client.state?.comments?.newestOnTop ?? false,
      imageOf: emoteImage,
    };
    const url = commentsSegmentUrl(canvas, index, group.length);
    if (this.lastCanvas.get(action.id) === url) return;
    this.lastCanvas.set(action.id, url);
    await action.setFeedback({ canvas: url });
  }

  private scroll(device: string, delta: number) {
    const max = Math.max(0, client.comments.length - 1);
    const next = Math.min(max, Math.max(0, (this.scrollBack.get(device) ?? 0) + delta));
    this.scrollBack.set(device, next);
    this.renderAll();
  }

  override onDialRotate(ev: DialRotateEvent<Settings>) {
    // 左に回すと古いコメントへ
    this.scroll(ev.action.device.id, -ev.payload.ticks);
  }

  override onDialDown(ev: DialDownEvent<Settings>) {
    this.scroll(ev.action.device.id, -Infinity);
  }

  override onTouchTap(ev: TouchTapEvent<Settings>) {
    this.scroll(ev.action.device.id, -Infinity);
  }
}
