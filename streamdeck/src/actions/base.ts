import { SingletonAction, type Action, type DialAction, type DidReceiveSettingsEvent, type KeyAction, type WillAppearEvent, type WillDisappearEvent } from '@elgato/streamdeck';
import type { JsonObject } from '@elgato/utils';
import { client } from '../client';
import { disconnectedFeedback, disconnectedKey, keyImageUrl, type DialFeedback, type KeyImage } from '../render';
import type { RemoteState } from '../protocol';

/**
 * unacast の状態を表示するアクションの共通部分。
 * 表示中のボタン・ダイヤルの設定を覚えておき、unacast の状態が変わるたびに全部を描き直す。
 * 同じ内容の描き直しは Stream Deck へ送らない。
 */
export abstract class UnacastAction<T extends JsonObject> extends SingletonAction<T> {
  /** ボタン・ダイヤルごとの設定 */
  protected readonly settingsById = new Map<string, T>();
  /** ボタン・ダイヤルごとの、最後に送った表示 */
  private readonly lastRendered = new Map<string, string>();

  /** 未接続の時に表示する機能名 */
  protected abstract readonly title: string;

  constructor() {
    super();
    client.subscribe(() => this.renderAll());
  }

  override onWillAppear(ev: WillAppearEvent<T>): Promise<void> {
    this.settingsById.set(ev.action.id, ev.payload.settings);
    this.lastRendered.delete(ev.action.id);
    return this.render(ev.action);
  }

  override onWillDisappear(ev: WillDisappearEvent<T>): void {
    this.settingsById.delete(ev.action.id);
    this.lastRendered.delete(ev.action.id);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<T>): Promise<void> {
    this.settingsById.set(ev.action.id, ev.payload.settings);
    return this.render(ev.action);
  }

  protected settingsOf(action: { id: string }): T {
    return this.settingsById.get(action.id) ?? ({} as T);
  }

  protected renderAll() {
    for (const action of this.actions) void this.render(action);
  }

  /** 表示を描き直す */
  protected async render(action: Action<T>): Promise<void> {
    const state = client.state;
    if (action.isKey()) {
      const image = state ? this.keyImage(state, this.settingsOf(action)) : disconnectedKey(this.title, client.connection);
      await this.setKeyImage(action, image);
    } else if (action.isDial()) {
      const feedback = state ? this.dialFeedback(state, this.settingsOf(action), action) : disconnectedFeedback(this.title, client.connection);
      await this.setDialFeedback(action, feedback);
    }
  }

  /** ボタンの表示。画像の data URL を返してもよい。ボタンに置けないアクションでは使わない */
  protected keyImage(_state: RemoteState, _settings: T): KeyImage | string {
    return { label: this.title, main: '', background: '#000000' };
  }

  /** ダイヤルの表示。ダイヤルに置けないアクションでは使わない */
  protected dialFeedback(_state: RemoteState, _settings: T, _action: DialAction<T>): DialFeedback {
    return { title: this.title, value: '', indicator: { value: 0 } };
  }

  private async setKeyImage(action: KeyAction<T>, image: KeyImage | string) {
    const url = typeof image === 'string' ? image : keyImageUrl(image);
    if (this.lastRendered.get(action.id) === url) return;
    this.lastRendered.set(action.id, url);
    await action.setImage(url);
  }

  private async setDialFeedback(action: DialAction<T>, feedback: DialFeedback) {
    // 値が undefined の項目は送らない
    const json = JSON.stringify(feedback);
    if (this.lastRendered.get(action.id) === json) return;
    this.lastRendered.set(action.id, json);
    await action.setFeedback(JSON.parse(json));
  }
}
