import streamDeck from '@elgato/streamdeck';
import { client, parsePort } from './client';
import { ChatWindowAction } from './actions/chatWindow';
import { CommentsAction } from './actions/comments';
import { ServerAction } from './actions/server';
import { SourceAction } from './actions/source';
import { SourcesAction } from './actions/sources';
import { SpeechStopAction } from './actions/speech';
import { ThreadAction } from './actions/thread';
import { VolumeAction } from './actions/volume';

streamDeck.logger.setLevel('info');

streamDeck.actions.registerAction(new ServerAction());
streamDeck.actions.registerAction(new SpeechStopAction());
streamDeck.actions.registerAction(new ChatWindowAction());
streamDeck.actions.registerAction(new SourceAction());
streamDeck.actions.registerAction(new SourcesAction());
streamDeck.actions.registerAction(new VolumeAction());
streamDeck.actions.registerAction(new ThreadAction());
streamDeck.actions.registerAction(new CommentsAction());

// 接続先のポートは全ボタン共通の設定 (グローバル設定) に持つ。ボタンの設定画面で変えるとつなぎ直す
streamDeck.settings.onDidReceiveGlobalSettings<{ port?: string }>((ev) => client.start(parsePort(ev.settings.port)));

await streamDeck.connect();
const settings = await streamDeck.settings.getGlobalSettings<{ port?: string }>();
client.start(parsePort(settings.port));
