import { action, type DialAction, type DialDownEvent, type DialRotateEvent, type TouchTapEvent, type WillAppearEvent } from '@elgato/streamdeck';
import { client } from '../client';
import { VOLUME_RANGE, volumeFeedback, volumeOf, type DialFeedback, type VolumeTarget } from '../render';
import type { RemoteState } from '../protocol';
import { UnacastAction } from './base';

type Settings = { target?: VolumeTarget };

/** ダイヤル1目盛りで変える量 */
export const VOLUME_STEP = 2;
/** 回した値を unacast からの状態より優先する時間 (回している最中に、少し前の値で表示が戻らないように) */
const PENDING_MS = 1500;

const targetOf = (settings: Settings): VolumeTarget => (settings.target === 'se' ? 'se' : 'speech');

/** 回した後の音量 */
export const nextVolume = (current: number, ticks: number, target: VolumeTarget) => {
  const { min, max } = VOLUME_RANGE[target];
  return Math.min(max, Math.max(min, current + ticks * VOLUME_STEP));
};

/**
 * 音量ダイヤル (読み上げ・着信音)。回すと音量を変える。
 * 押すと、読み上げは読み上げを中断し、着信音は鳴らす/鳴らさないを切り替える。
 */
@action({ UUID: 'com.pasta04.unacast.volume' })
export class VolumeAction extends UnacastAction<Settings> {
  protected readonly title = '音量';
  /** 回している最中の値 */
  private readonly pending = new Map<VolumeTarget, { value: number; at: number }>();

  private currentValue(state: RemoteState, target: VolumeTarget) {
    const p = this.pending.get(target);
    return p && Date.now() - p.at < PENDING_MS ? p.value : volumeOf(state, target);
  }

  protected override dialFeedback(state: RemoteState, settings: Settings): DialFeedback {
    const target = targetOf(settings);
    return volumeFeedback(state, target, this.currentValue(state, target));
  }

  override async onWillAppear(ev: WillAppearEvent<Settings>) {
    await super.onWillAppear(ev);
    if (ev.action.isDial()) await this.setTriggerDescription(ev.action, ev.payload.settings);
  }

  private setTriggerDescription(action: DialAction<Settings>, settings: Settings) {
    return action.setTriggerDescription(
      targetOf(settings) === 'se' ? { rotate: '着信音量', push: '着信音 ON/OFF', touch: '着信音 ON/OFF' } : { rotate: '読み上げ音量', push: '読み上げ中断', touch: '読み上げ中断' },
    );
  }

  override async onDialRotate(ev: DialRotateEvent<Settings>) {
    const state = client.state;
    if (!state) return ev.action.showAlert();
    const target = targetOf(ev.payload.settings);
    const value = nextVolume(this.currentValue(state, target), ev.payload.ticks, target);
    this.pending.set(target, { value, at: Date.now() });
    client.send({ command: 'config.set', key: target === 'se' ? 'playSeVolume' : 'bouyomiVolume', value });
    // 同じ対象のダイヤルが複数あっても揃える
    this.renderAll();
  }

  private press(settings: Settings) {
    const state = client.state;
    if (!state) return false;
    if (targetOf(settings) === 'se') return client.send({ command: 'config.set', key: 'playSe', value: !state.se.enabled });
    return client.send({ command: 'speech.stop' });
  }

  override async onDialDown(ev: DialDownEvent<Settings>) {
    if (!this.press(ev.payload.settings)) await ev.action.showAlert();
  }

  override async onTouchTap(ev: TouchTapEvent<Settings>) {
    if (!this.press(ev.payload.settings)) await ev.action.showAlert();
  }
}
