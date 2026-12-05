// Build-time sync: repository docs -> generated Starlight pages and public assets.
// Fails the build on a missing doc source or a broken relative link.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGES, demoVideo, localizeMedia, pictureToDuo, rewriteLinks, stripH1, withFrontmatter } from './docs.mjs';

/** Images under docs/ that the site publishes in public/media/. */
export const MEDIA = ['demo.gif'];
/** The demo video files (scripts/demo/encode.mjs); the site plays them in place of the GIF once all are recorded. */
export const VIDEO_MEDIA = ['demo.webm', 'demo.mp4', 'demo-poster.png'];

/**
 * @param {{ repoRoot: string, siteRoot: string, repoUrl: string, branch: string, basePath: string, log?: (s: string) => void }} opts
 */
export function runSync({ repoRoot, siteRoot, repoUrl, branch, basePath, log = () => {} }) {
  const generatedDir = join(siteRoot, 'src', 'generated');
  const docsOut = join(siteRoot, 'src', 'content', 'docs');
  const publicDir = join(siteRoot, 'public');
  rmSync(docsOut, { recursive: true, force: true });
  mkdirSync(generatedDir, { recursive: true });
  mkdirSync(docsOut, { recursive: true });

  const published = new Map(PAGES.map((p) => [p.source, p.slug]));
  const video = VIDEO_MEDIA.every((name) => existsSync(join(repoRoot, 'docs', name)));
  const media = video ? [...MEDIA, ...VIDEO_MEDIA] : MEDIA;
  const kindOf = (repoPath) => {
    const abs = join(repoRoot, repoPath);
    if (!existsSync(abs)) return null;
    return statSync(abs).isDirectory() ? 'dir' : 'file';
  };

  for (const page of PAGES) {
    const src = join(repoRoot, page.source);
    if (!existsSync(src)) throw new Error(`required doc source is missing: ${page.source}`);
    const md = readFileSync(src, 'utf8');
    const raw = pictureToDuo(localizeMedia(video ? demoVideo(md) : md, basePath, media));
    const toRoot = page.slug ? '../' : './';
    const body = rewriteLinks(stripH1(raw), { sourcePath: page.source, published, kindOf, repoUrl, branch, toRoot });
    writeFileSync(join(docsOut, `${page.slug || 'index'}.md`), withFrontmatter(page, body));
    log(`page /${page.slug} <- ${page.source}`);
  }

  rmSync(join(publicDir, 'media'), { recursive: true, force: true });
  mkdirSync(join(publicDir, 'media'), { recursive: true });
  for (const name of media) cpSync(join(repoRoot, 'docs', name), join(publicDir, 'media', name));
  log(`media: ${media.map((n) => `docs/${n}`).join(', ')} -> public/media`);

  writeFileSync(
    join(generatedDir, 'docs.json'),
    `${JSON.stringify(PAGES.map(({ slug, group, title, label, description }) => ({ slug, group, title, label: label ?? title, description })), null, 2)}\n`,
  );
  return { pages: PAGES };
}
