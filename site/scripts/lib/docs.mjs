// Turns repository docs/*.md into Starlight pages: drops the H1 (Starlight
// renders the title), rewrites relative links, and adds frontmatter. Pure
// functions; the filesystem work lives in sync.mjs.
import { posix } from 'node:path';

/**
 * Every docs page, in sidebar order. `slug: ''` is the home page. `label` is
 * the sidebar text when it differs from `title`.
 */
export const PAGES = [
  {
    slug: '',
    source: 'docs/index.md',
    group: 'Start',
    title: 'Temmo',
    label: 'Overview',
    description: 'Phone chat, approvals, and live activity for Claude Code, Codex, Cursor, and OpenCode agents over a private, local message bus.',
  },
  {
    slug: 'quick-start',
    source: 'docs/quick-start.md',
    group: 'Start',
    title: 'Quick start',
    description: 'Start Postgres, then one command installs the message bus, every harness plugin and the phone UI.',
  },
  {
    slug: 'install',
    source: 'docs/install.md',
    group: 'Start',
    title: 'Install',
    description: 'Install the plugin by hand for Claude Code, Codex, Cursor, or OpenCode.',
  },
  {
    slug: 'phone-ui',
    source: 'docs/phone-ui.md',
    group: 'Guides',
    title: 'Phone UI',
    description: 'The operator web UI: Home, chat, activity, starting sessions, wake and compact, Tailscale, push notifications.',
  },
  {
    slug: 'afk',
    source: 'docs/afk.md',
    group: 'Guides',
    title: 'AFK mode',
    description: 'Tell every agent the operator is away: progress posts, phone questions, and Stop-hook waits.',
  },
  {
    slug: 'approvals',
    source: 'docs/approvals.md',
    group: 'Guides',
    title: 'Approvals and questions',
    description: 'Answer permission prompts and agent questions from the phone.',
  },
  {
    slug: 'messaging',
    source: 'docs/messaging.md',
    group: 'Guides',
    title: 'Messaging',
    description: 'CLI and MCP tools for agent and operator messages, Stop continuation, urgent messages, receipts.',
  },
  {
    slug: 'activity',
    source: 'docs/activity.md',
    group: 'Guides',
    title: 'Activity',
    description: 'What hooks publish about each session, per harness, and what it costs.',
  },
  {
    slug: 'github-sign-in',
    source: 'docs/github-sign-in.md',
    group: 'Guides',
    title: 'GitHub sign-in',
    description: 'Optional GitHub OAuth sign-in for the UI, with a login allowlist.',
  },
  {
    slug: 'configuration',
    source: 'docs/configuration.md',
    group: 'Reference',
    title: 'Configuration',
    description: 'defaults.json auto-join, projects.json, environment variables, and topics.',
  },
  {
    slug: 'security',
    source: 'docs/security.md',
    group: 'Reference',
    title: 'Security model',
    description: 'What is sent, who can read and write it, and what is trusted.',
  },
  {
    slug: 'troubleshooting',
    source: 'docs/troubleshooting.md',
    group: 'Reference',
    title: 'Troubleshooting',
    description: 'Known limits, exit codes, and fixes for common failures.',
  },
  {
    slug: 'rename',
    source: 'docs/rename.md',
    group: 'Reference',
    title: 'Rename from ai-collab',
    description: 'The new names, the aliases kept for old installs, and what setup migrates.',
  },
  {
    slug: 'development',
    source: 'docs/development.md',
    group: 'Reference',
    title: 'Development',
    description: 'Tests, git hooks, CI, releases, and re-recording the demo.',
  },
  {
    slug: 'mission',
    source: 'docs/mission.md',
    group: 'Reference',
    title: 'PM mission file',
    description: 'MISSION.md: the mission, goals and rules the PM owns, in git, plus the review every scheduled run ends with.',
  },
];

/**
 * Replace text segments outside fenced code and inline code with fn(segment).
 * @param {string} md
 * @param {(s: string) => string} fn
 */
export function mapProse(md, fn) {
  const lines = md.split('\n');
  const out = [];
  let fence = null;
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    // Mask inline code spans so links inside them stay literal, while a code
    // span inside link text still survives the rewrite.
    const spans = [];
    const masked = buf.join('\n').replace(/(`+)[^`\n]*?\1/g, (m) => `\u0000${spans.push(m) - 1}\u0000`);
    out.push(fn(masked).replace(/\u0000(\d+)\u0000/g, (_m, i) => spans[Number(i)]));
    buf = [];
  };
  for (const line of lines) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) {
        flush();
        fence = f[1][0];
        out.push(line);
      } else if (f[1][0] === fence) {
        out.push(line);
        fence = null;
      } else out.push(line);
    } else if (fence !== null) out.push(line);
    else buf.push(line);
  }
  flush();
  return out.join('\n');
}

/**
 * Rewrite relative Markdown links.
 *  - a link to another published doc becomes a site-relative page link
 *  - any other existing repository path becomes a GitHub blob/tree URL
 *  - a link to a missing path throws, so a broken link fails the build
 *
 * @param {string} md
 * @param {object} ctx
 * @param {string} ctx.sourcePath repo-relative path of the source file, e.g. docs/a.md
 * @param {Map<string, string>} ctx.published repo-relative source path -> slug ('' is the home page)
 * @param {(repoPath: string) => 'file' | 'dir' | null} ctx.kindOf
 * @param {string} ctx.repoUrl
 * @param {string} ctx.branch
 * @param {string} [ctx.toRoot] relative path from the page to the site root: '../' for /slug/, './' for the home page
 */
export function rewriteLinks(md, { sourcePath, published, kindOf, repoUrl, branch, toRoot = '../' }) {
  const dir = posix.dirname(sourcePath);
  return mapProse(md, (prose) =>
    prose.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (whole, bang, text, href, title) => {
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) return whole;
      if (href.startsWith('/')) return whole;
      const [pathPart, hash = ''] = href.split(/#(.*)/s);
      const decoded = decodeURI(pathPart);
      const target = posix.normalize(posix.join(dir, decoded));
      if (target.startsWith('..')) throw new Error(`${sourcePath}: link "${href}" leaves the repository`);
      const slug = published.get(target);
      if (slug !== undefined) return `${bang}[${text}](${toRoot}${slug ? `${slug}/` : ''}${hash ? `#${hash}` : ''}${title})`;
      const kind = kindOf(target);
      if (!kind) throw new Error(`${sourcePath}: link "${href}" points to ${target}, which does not exist`);
      const where = `${repoUrl}/${kind === 'dir' ? 'tree' : 'blob'}/${branch}/${target.replace(/\/$/, '')}`;
      return `${bang}[${text}](${where}${hash ? `#${hash}` : ''}${title})`;
    }),
  );
}

/**
 * Point relative `media/...` URLs, and the listed docs/ files, in HTML attributes
 * (src, srcset, poster) at the copy the build publishes under `basePath`, so they
 * resolve from any page depth.
 * @param {string} md
 * @param {string} basePath e.g. /temmo/
 * @param {string[]} [files] file names in docs/ published as media/<name>
 */
export function localizeMedia(md, basePath, files = []) {
  const base = basePath.replace(/\/?$/, '/');
  const out = md.replace(/\b(src|srcset|poster)="(?:\.\/)?media\//g, `$1="${base}media/`);
  return out.replace(/\b(src|srcset|poster)="(?:\.\/)?([^"/]+)"/g, (whole, attr, name) => (files.includes(name) ? `${attr}="${base}media/${name}"` : whole));
}

/**
 * On the site home, the demo GIF becomes a looping video (WebM, then MP4) with a poster; the GIF stays as the
 * fallback. GitHub READMEs cannot play repo-relative video, so README.md keeps its GIF.
 * @param {string} md
 */
export function demoVideo(md) {
  return md.replace(/^<img src="(?:\.\/)?demo\.gif" alt="([^"]*)"[^>]*?\/?>$/m, (_m, alt) =>
    [
      '<p align="center">',
      `<video autoplay muted loop playsinline width="390" height="815" poster="demo-poster.png" aria-label="${alt}">`,
      '<source src="demo.webm" type="video/webm" />',
      '<source src="demo.mp4" type="video/mp4" />',
      `<img src="demo.gif" alt="${alt}" width="390" />`,
      '</video>',
      '</p>',
    ].join('\n'),
  );
}

const PICTURE = /<picture>\s*<source media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"\s*\/?>\s*<img src="([^"]+)" alt="([^"]*)"[^>]*?\/?>\s*<\/picture>/g;
const PLAIN_IMG = /<img src="([^"]+)" alt="([^"]*)"[^>]*?\/?>/g;
const CENTERED = /<p align="center">\n([\s\S]*?)\n<\/p>/g;
const CAPTION = /<sub>([\s\S]*?)<\/sub>/;

/** Figure class from what it shows: benchmark chart, wide overview, animation, side-by-side pair. */
function figureKind(src, count) {
  if (count > 1) return 'pair';
  if (/\/media\/(?:contextbench|termbench)-/.test(src)) return 'chart';
  if (/-wide\.png$/.test(src)) return 'wide';
  if (/\.gif$/.test(src)) return 'animation';
  return 'plain';
}

/**
 * Turn GitHub-style figures into the site's figures.
 *
 * - A light/dark `<picture>` becomes the theme-toggled duo (`sc-diagram-duo`); a plain `<img>` stays one image.
 * - `<p align="center">` (GitHub's centering) holding pictures or images, and an optional `<sub>` caption,
 *   becomes `<figure class="sc-figure sc-figure--<kind>">` with a `<figcaption>`. A block holding a
 *   `<video>` stays as written, so its `<img>` fallback does not replace the video.
 * - A bare `<picture>` outside such a paragraph becomes an uncaptioned figure. Other pictures are left alone.
 * @param {string} md
 */
export function pictureToDuo(md) {
  const duo = (dark, light, alt) =>
    `<div class="sc-diagram-duo">\n<img class="sc-diagram-light" src="${light}" alt="${alt}" />\n<img class="sc-diagram-dark" src="${dark}" alt="${alt}" />\n</div>`;
  const figure = (items, caption) =>
    [`<figure class="sc-figure sc-figure--${figureKind(items[0].src, items.length)}">`, ...items.map((i) => i.html), ...(caption ? [`<figcaption>${caption.trim()}</figcaption>`] : []), '</figure>'].join('\n');

  const centered = md.replace(CENTERED, (whole, inner) => {
    if (/<video\b/.test(inner)) return whole;
    const items = [];
    const rest = inner.replace(PICTURE, (_m, dark, light, alt) => {
      items.push({ src: light, html: duo(dark, light, alt) });
      return '';
    });
    for (const [, src, alt] of rest.matchAll(PLAIN_IMG)) items.push({ src, html: `<img class="sc-figure-img" src="${src}" alt="${alt}" />` });
    if (!items.length) return whole;
    return figure(items, CAPTION.exec(rest)?.[1]);
  });
  return centered.replace(PICTURE, (_m, dark, light, alt) => figure([{ src: light, html: duo(dark, light, alt) }]));
}

/** Drop the leading H1; Starlight renders the title from frontmatter. */
export function stripH1(md) {
  return md.replace(/^\s*#\s+.+\n+/, '');
}

/** Quote a scalar for YAML frontmatter. */
export function yamlString(s) {
  return JSON.stringify(s);
}

/**
 * @param {{ title: string, description: string }} meta
 * @param {string} body
 */
export function withFrontmatter({ title, description }, body) {
  return `---\ntitle: ${yamlString(title)}\ndescription: ${yamlString(description)}\n---\n\n${body.trim()}\n`;
}
