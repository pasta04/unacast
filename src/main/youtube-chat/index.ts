import { LiveChat, type YoutubeChatEvents } from './live-chat';
import { ApiLiveChat } from './api-live-chat';
import type { EventEmitter } from '../EventEmitter';

/** YouTube のコメント取得 (ページから取得する LiveChat か、YouTube Data API で取得する ApiLiveChat) */
export type YoutubeChatClient = EventEmitter<YoutubeChatEvents> & { start(): void; stop(reason?: string): void };

export { LiveChat, ApiLiveChat };
