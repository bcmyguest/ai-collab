import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PAGES, demoVideo, localizeMedia, pictureToDuo } from './lib/docs.mjs';
import { MEDIA, VIDEO_MEDIA, runSync } from './lib/sync.mjs';

test('demoVideo: the home-page demo GIF becomes an autoplaying muted looping video with a poster', () => {
  const md = 'intro\n\n<img src="demo.gif" alt="Temmo demo" width="390" />\n\n- list';
  const out = pictureToDuo(localizeMedia(demoVideo(md), '/t/', [...MEDIA, ...VIDEO_MEDIA]));
  assert.match(out, /<video autoplay muted loop playsinline [^>]*poster="\/t\/media\/demo-poster\.png"/);
  assert.match(out, /<source src="\/t\/media\/demo\.webm" type="video\/webm" \/>\n<source src="\/t\/media\/demo\.mp4" type="video\/mp4" \/>/);
  assert.match(out, /<img src="\/t\/media\/demo\.gif" alt="Temmo demo" width="390" \/>\n<\/video>/);
  assert.doesNotMatch(out, /<figure/);
  assert.equal(demoVideo('<img src="other.gif" alt="x" />'), '<img src="other.gif" alt="x" />');
});

test('sync plays the video only once every video file is recorded', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-sync-'));
  try {
    for (const p of PAGES) {
      mkdirSync(join(root, 'repo', p.source, '..'), { recursive: true });
      writeFileSync(join(root, 'repo', p.source), p.slug === '' ? '# T\n\n<img src="demo.gif" alt="Temmo demo" width="390" />\n' : '# T\n');
    }
    writeFileSync(join(root, 'repo/docs/demo.gif'), 'gif');
    const run = () => {
      runSync({ repoRoot: join(root, 'repo'), siteRoot: join(root, 'site'), repoUrl: 'https://x', branch: 'main', basePath: '/t/' });
      return readFileSync(join(root, 'site/src/content/docs/index.md'), 'utf8');
    };
    assert.doesNotMatch(run(), /<video/);
    for (const name of VIDEO_MEDIA) writeFileSync(join(root, 'repo/docs', name), name);
    assert.match(run(), /<video autoplay muted loop playsinline/);
    assert.equal(readFileSync(join(root, 'site/public/media/demo.mp4'), 'utf8'), 'demo.mp4');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
