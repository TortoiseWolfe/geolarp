// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { detectedConfig } from '@/config/project-detected';
import { resolveDocLink } from './links';
import { DOCS } from './registry';
import { renderDoc } from './render';

const repo = detectedConfig.projectUrl;
const base = detectedConfig.basePath;

describe('resolveDocLink', () => {
  it('sends a document with its own page to that page, anchor and all', () => {
    expect(
      resolveDocLink('./docs/AUTH-SETUP.md#keys', 'README.md', 'href')
    ).toBe(`${base}/docs/auth-and-sessions/#keys`);
  });

  it('sends any other repository file to GitHub', () => {
    expect(
      resolveDocLink('FORK-CHECKLIST.md', 'docs/AUTH-SETUP.md', 'href')
    ).toBe(`${repo}/blob/main/docs/FORK-CHECKLIST.md`);
  });

  it('asks GitHub for the bytes of an image, not the page about it', () => {
    expect(
      resolveDocLink(
        './architecture-simple.png',
        'docs/architecture/README.md',
        'src'
      )
    ).toBe(`${repo}/raw/main/docs/architecture/architecture-simple.png`);
  });

  it('leaves absolute links, anchors and site paths alone', () => {
    for (const href of [
      'https://example.com/a',
      'mailto:a@example.com',
      '#section',
      '/status',
    ]) {
      expect(resolveDocLink(href, 'README.md', 'href')).toBe(href);
    }
  });

  it('refuses a link to a file that is not there', () => {
    expect(() => resolveDocLink('./nope.md', 'README.md', 'href')).toThrow(
      'does not exist'
    );
  });
});

describe('every /docs page', () => {
  it.each(DOCS.map((d) => d.file))(
    '%s renders with no relative links left',
    async (file) => {
      const { html } = await renderDoc(file);
      const relative = [...html.matchAll(/\s(?:href|src)="([^"]*)"/g)]
        .map((m) => m[1])
        .filter((v) => !/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(v));
      expect(relative).toEqual([]);
    }
  );
});
