import { action } from '@elgato/streamdeck';
import { sourcesKeyUrl, type KeyImage } from '../render';
import type { RemoteSource, RemoteState } from '../protocol';
import { UnacastAction } from './base';

type Settings = {
  /** 表示する取得先。選んでいなければ、unacast で設定済みの取得先をすべて出す */
  sources?: RemoteSource[];
};

/** 複数の取得先の接続状態を1つのボタンにまとめて表示する (表示だけ。押しても何もしない) */
@action({ UUID: 'com.pasta04.unacast.sources' })
export class SourcesAction extends UnacastAction<Settings> {
  protected readonly title = '取得先一覧';

  protected override keyImage(state: RemoteState, settings: Settings): KeyImage | string {
    return sourcesKeyUrl(state, Array.isArray(settings.sources) ? settings.sources : undefined);
  }
}
