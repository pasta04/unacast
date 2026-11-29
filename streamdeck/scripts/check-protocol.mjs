// unacast 本体とプラグインのやり取りの定義 (protocol.ts) が同じかを確かめる。先頭のコメントは除いて比べる
import fs from 'node:fs';

const body = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/^\/\*\*[\s\S]*?\*\/\s*/, '');
if (body('../../src/main/remoteControl/protocol.ts') !== body('../src/protocol.ts')) {
  console.error('src/protocol.ts が unacast 本体の src/main/remoteControl/protocol.ts と違います。両方を合わせてください');
  process.exit(1);
}
console.log('protocol.ts: OK');
