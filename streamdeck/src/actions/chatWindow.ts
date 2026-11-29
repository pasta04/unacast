import { action, type KeyDownEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { CHAT_WINDOW_MODE_LABELS, chatWindowKey, type ChatWindowModeKey, type KeyImage } from '../render';
import type { RemoteState } from '../protocol';
import { UnacastAction } from './base';

type Settings = { mode?: ChatWindowModeKey };

const modeOf = (settings: Settings): ChatWindowModeKey => (settings.mode && settings.mode in CHAT_WINDOW_MODE_LABELS ? settings.mode : 'clickThrough');

/** チャットウィンドウの表示モード (最前面・枠なし透過・クリック透過) の切り替え。どれを切り替えるかはボタンの設定で選ぶ */
@action({ UUID: 'com.pasta04.unacast.chat-window' })
export class ChatWindowAction extends UnacastAction<Settings> {
  protected readonly title = 'チャット';

  protected override keyImage(state: RemoteState, settings: Settings): KeyImage {
    return chatWindowKey(state, modeOf(settings));
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>) {
    const state = client.state;
    const mode = modeOf(ev.payload.settings);
    if (!state || !client.send({ command: 'chatWindow.set', patch: { [mode]: !state.chatWindow[mode] } })) await ev.action.showAlert();
  }
}
