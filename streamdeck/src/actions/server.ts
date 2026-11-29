import { action, type KeyDownEvent, type KeyUpEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { serverKey, type KeyImage } from '../render';
import type { RemoteState } from '../protocol';
import { UnacastAction } from './base';

/** 停止はうっかり押しを防ぐため、この時間以上の長押しで行う */
export const STOP_HOLD_MS = 1000;

type Settings = Record<string, never>;

/** サーバー起動・停止。停止中に押すと起動し、起動中に長押しすると停止する */
@action({ UUID: 'com.pasta04.unacast.server' })
export class ServerAction extends UnacastAction<Settings> {
  protected readonly title = 'サーバー';
  private readonly pressedAt = new Map<string, number>();

  protected override keyImage(state: RemoteState): KeyImage {
    return serverKey(state);
  }

  override onKeyDown(ev: KeyDownEvent<Settings>) {
    this.pressedAt.set(ev.action.id, Date.now());
  }

  override async onKeyUp(ev: KeyUpEvent<Settings>) {
    const pressedAt = this.pressedAt.get(ev.action.id) ?? Date.now();
    this.pressedAt.delete(ev.action.id);
    const state = client.state;
    if (!state) return ev.action.showAlert();
    if (state.server.running) {
      if (Date.now() - pressedAt < STOP_HOLD_MS) return ev.action.showAlert();
      if (client.send({ command: 'server.stop' })) return ev.action.showOk();
    } else if (state.server.canStart && client.send({ command: 'server.start' })) {
      return ev.action.showOk();
    }
    return ev.action.showAlert();
  }
}
