import { action, type KeyDownEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { speechKey, type KeyImage } from '../render';
import type { RemoteState } from '../protocol';
import { UnacastAction } from './base';

type Settings = Record<string, never>;

/** 読み上げ中断。読み上げ中は赤く表示する */
@action({ UUID: 'com.pasta04.unacast.speech-stop' })
export class SpeechStopAction extends UnacastAction<Settings> {
  protected readonly title = '読み上げ';

  protected override keyImage(state: RemoteState): KeyImage {
    return speechKey(state);
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>) {
    if (!client.send({ command: 'speech.stop' })) await ev.action.showAlert();
  }
}
