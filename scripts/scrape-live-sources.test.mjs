import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extract, pick } from './scrape-live-sources.mjs';

test('pick prefiere la URL con el nombre del canal y no adivina entre varias', () => {
  const urls = ['https://a.net/live/abejalestvlive.m3u8', 'https://b.net/trt/playlist.m3u8'];
  assert.equal(pick('AbejalesTV', urls), urls[0]);
  assert.equal(pick('Otro Canal', urls), null);
  assert.equal(pick('Otro Canal', [urls[1]]), urls[1]);
});

test('extract encuentra m3u8 escapados e iframes, sin redes sociales', () => {
  const html = `<script>src:"https:\\/\\/x.com\\/a.m3u8?x=1&amp;y=2"</script>
    <iframe src="/player.html"></iframe><iframe src="https://www.facebook.com/plugins/x"></iframe>`;
  const { m3u8, frames } = extract(html, 'https://canal.tv/');
  assert.deepEqual(m3u8, ['https://x.com/a.m3u8?x=1&y=2']);
  assert.deepEqual(frames, ['https://canal.tv/player.html']);
});
