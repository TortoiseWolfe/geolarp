import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { detectedConfig } from '@/config/project-detected';
import { DOCS } from './registry';

/**
 * A link written for the repository, turned into one that works on the site.
 *
 * The documents behind `/docs` are read on GitHub too, so their links are
 * relative to the file (`./docs/FORKING.md`). Served as-is from `/docs/<slug>/`
 * they all 404. A target that has its own `/docs` page goes there; anything
 * else goes to the repository on GitHub.
 */
export function resolveDocLink(
  href: string,
  fromFile: string,
  kind: 'href' | 'src'
): string {
  // Already absolute, a same-page anchor, or a site path: leave it.
  if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) return href;

  const [, path, anchor = ''] = /^([^#]*)(#.*)?$/.exec(href) ?? [];
  if (!path) return href;
  const target = posix.normalize(posix.join(posix.dirname(fromFile), path));

  const page = DOCS.find((d) => d.file === target);
  if (page && kind === 'href') {
    return `${detectedConfig.basePath}/docs/${page.slug}/${anchor}`;
  }

  // A missing file would only move the 404 to GitHub, so fail the build.
  if (!existsSync(join(process.cwd(), target))) {
    throw new Error(`${fromFile} links to ${href}, which does not exist`);
  }
  const view = kind === 'src' ? 'raw' : 'blob';
  return `${detectedConfig.projectUrl}/${view}/main/${target}${anchor}`;
}

/** Apply `resolveDocLink` to every `href` and `src` in rendered HTML. */
export function resolveDocLinks(html: string, fromFile: string): string {
  return html.replace(/<(a|img|source)\b[^>]*>/gi, (tag) =>
    tag.replace(
      /\s(href|src)="([^"]*)"/gi,
      (_, attr: 'href' | 'src', value: string) =>
        ` ${attr}="${resolveDocLink(value, fromFile, attr)}"`
    )
  );
}
