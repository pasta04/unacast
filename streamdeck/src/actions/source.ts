import { action, type KeyDownEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { sourceKey, SOURCE_LABELS, type KeyImage } from '../render';
import type { RemoteSource, RemoteState } from '../protocol';
import { UnacastAction } from './base';

type Settings = {
  source?: RemoteSource;
  /** 押した時の動作。toggle = 配信画面に表示するかを切り替える, none = 何もしない (表示だけ) */
  press?: 'toggle' | 'none';
};

const sourceOf = (settings: Settings): RemoteSource => (settings.source && settings.source in SOURCE_LABELS ? settings.source : 'youtube');

/** 取得先の接続状態と、配信画面に表示するかの表示。押すと配信画面への表示を切り替える */
@action({ UUID: 'com.pasta04.unacast.source' })
export class SourceAction extends UnacastAction<Settings> {
  protected readonly title = '取得先';

  protected override keyImage(state: RemoteState, settings: Settings): KeyImage {
    return sourceKey(state, sourceOf(settings));
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>) {
    if (ev.payload.settings.press === 'none') return;
    const state = client.state;
    const source = sourceOf(ev.payload.settings);
    if (!state || !client.send({ command: 'config.set', key: 'sourceBroadcast', source, value: !state.sources[source].broadcast })) {
      await ev.action.showAlert();
    }
  }
}
