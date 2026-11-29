import { action, type DialDownEvent, type KeyDownEvent, type TouchTapEvent, type WillAppearEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { threadFeedback, threadKey, type DialFeedback, type KeyImage } from '../render';
import type { RemoteState } from '../protocol';
import { UnacastAction } from './base';

type Settings = Record<string, never>;

/** スレ状況 (ダイヤル・ボタン)。スレタイトルとレス数を表示し、上限が近づくと色が変わる。押すとスレッドブラウザを開く */
@action({ UUID: 'com.pasta04.unacast.thread' })
export class ThreadAction extends UnacastAction<Settings> {
  protected readonly title = 'スレ';

  protected override dialFeedback(state: RemoteState): DialFeedback {
    return threadFeedback(state);
  }

  protected override keyImage(state: RemoteState): KeyImage {
    return threadKey(state);
  }

  override async onWillAppear(ev: WillAppearEvent<Settings>) {
    await super.onWillAppear(ev);
    if (ev.action.isDial()) await ev.action.setTriggerDescription({ push: 'スレッドブラウザを開く', touch: 'スレッドブラウザを開く' });
  }

  private async open(action: { showAlert(): Promise<void> }) {
    if (!client.send({ command: 'thread.openBrowser' })) await action.showAlert();
  }

  override onDialDown(ev: DialDownEvent<Settings>) {
    return this.open(ev.action);
  }

  override onTouchTap(ev: TouchTapEvent<Settings>) {
    return this.open(ev.action);
  }

  override onKeyDown(ev: KeyDownEvent<Settings>) {
    return this.open(ev.action);
  }
}
