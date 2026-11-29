import streamDeck from '@elgato/streamdeck';
import { client, parsePort } from './client';
import { ChatWindowAction } from './actions/chatWindow';
import { CommentsAction } from './actions/comments';
import { CommentTestAction } from './actions/commentTest';
import { ServerAction } from './actions/server';
import { SourceAction } from './actions/source';
import { SourcesAction } from './actions/sources';
import { SpeechStopAction } from './actions/speech';
import { ThreadAction } from './actions/thread';
import { VolumeAction } from './actions/volume';
import { parseCommentFontSize } from './commentsRender';

streamDeck.logger.setLevel('info');

const commentsAction = new CommentsAction();

streamDeck.actions.registerAction(new ServerAction());
streamDeck.actions.registerAction(new SpeechStopAction());
streamDeck.actions.registerAction(new CommentTestAction());
streamDeck.actions.registerAction(new ChatWindowAction());
streamDeck.actions.registerAction(new SourceAction());
streamDeck.actions.registerAction(new SourcesAction());
streamDeck.actions.registerAction(new VolumeAction());
streamDeck.actions.registerAction(new ThreadAction());
streamDeck.actions.registerAction(commentsAction);

/** 全ボタン共通の設定 (グローバル設定)。ボタンの設定画面からは文字列で来る */
type GlobalSettings = {
  /** 接続先の unacast のポート */
  port?: string;
  /** コメント表示の文字の大きさ (px) */
  commentFontSize?: string;
};

const applyGlobalSettings = (settings: GlobalSettings) => {
  commentsAction.setFontSize(parseCommentFontSize(settings.commentFontSize));
  // ポートが変わった時だけつなぎ直す (client.start が同じポートなら何もしない)
  client.start(parsePort(settings.port));
};

// ボタンの設定画面で全ボタン共通の設定を変えると、ここに届く
streamDeck.settings.onDidReceiveGlobalSettings<GlobalSettings>((ev) => applyGlobalSettings(ev.settings));

await streamDeck.connect();
applyGlobalSettings(await streamDeck.settings.getGlobalSettings<GlobalSettings>());
