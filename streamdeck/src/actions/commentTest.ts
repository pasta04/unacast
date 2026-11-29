import { action, type KeyDownEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { commentTestKey, type KeyImage } from '../render';
import { UnacastAction } from './base';

type Settings = Record<string, never>;

/** テストのコメントを流す (設定画面の「テスト」と同じ) */
@action({ UUID: 'com.pasta04.unacast.comment-test' })
export class CommentTestAction extends UnacastAction<Settings> {
  protected readonly title = 'テスト';

  protected override keyImage(): KeyImage {
    return commentTestKey();
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>) {
    if (!client.send({ command: 'comment.test' })) await ev.action.showAlert();
  }
}
