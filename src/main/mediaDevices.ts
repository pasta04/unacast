/**
 * 起動直後に navigator.mediaDevices.enumerateDevices() が返らなくなる問題への対策。
 *
 * enumerateDevices は Blink の中で「音声入力・映像入力・音声出力」の 3 種類を必ずまとめて要求し、
 * Chromium は 3 種類すべての列挙が終わるまで結果を返さない。Windows では映像入力 (カメラ) の列挙を
 * Video Capture サービス (utility process) が Media Foundation で行うが、これが起動のたびに
 * 一定の確率で返らなくなる。音声デバイスの列挙は終わっていても、カメラ待ちで結果が返らず、
 * 同じ起動の中の以後の呼び出しも、別のウィンドウからの呼び出しも、全部その後ろで待ち続ける。
 *
 * unacast はカメラを使わないので、次の 2 つで対処する。
 * 1. カメラ処理の D3D11 経路 (MediaFoundationD3D11VideoCapture) を切る。これで詰まらなくなる
 * 2. それでも詰まった時のために、renderer から頼まれたら Video Capture サービスを止める。
 *    Chromium はカメラの列挙を失敗として扱って待ちを解き、サービスは次に要る時に作り直される
 */
import { app, ipcMain } from 'electron';
import electronlog from 'electron-log';
import { electronEvent } from './const';
const log = electronlog.scope('mediaDevices');

const VIDEO_CAPTURE_SERVICE = 'video_capture.mojom.VideoCaptureService';

/** Chromium の機能を切る。app の ready より前に呼ぶ */
export const applyMediaDeviceWorkarounds = () => {
  const disabled = ['MediaFoundationD3D11VideoCapture'];
  const current = app.commandLine.getSwitchValue('disable-features');
  const merged = [...current.split(',').filter(Boolean), ...disabled];
  app.commandLine.appendSwitch('disable-features', [...new Set(merged)].join(','));
};

/** Video Capture サービスを止める。止めたプロセスの数を返す */
const restartVideoCaptureService = (): number => {
  const targets = app.getAppMetrics().filter((m) => m.type === 'Utility' && m.serviceName === VIDEO_CAPTURE_SERVICE);
  let killed = 0;
  for (const m of targets) {
    try {
      process.kill(m.pid);
      killed++;
    } catch (e) {
      log.warn(`failed to stop video capture service (pid=${m.pid}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  log.info(`video capture service stopped: ${killed}/${targets.length}`);
  return killed;
};

export const registerMediaDeviceHandlers = () => {
  ipcMain.handle(electronEvent.RESTART_VIDEO_CAPTURE_SERVICE, () => restartVideoCaptureService());
};
