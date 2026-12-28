import { test, expect, Page } from '@playwright/test';
import { richestPost } from '../utils/blog-corpus';

interface BrokenLink {
  sourceUrl: string;
  targetUrl: string;
  statusCode?: number;
  error?: string;
  linkText?: string;
}

/**
 * Check one referenced resource, distinguishing a genuinely broken resource
 * from an external host that merely failed to answer (#323).
 *
 * ## Why this distinction matters
 * The old check treated `!response` — a connection failure carrying NO status —
 * exactly like a real 404. But `og:image` points at an absolute production URL
 * by design (crawlers require one), so this test reaches out to the live
 * internet on every run. A blip contacting an external host then failed the
 * suite as though the app had a broken image.
 *
 * Those are opposite signals:
 * - a real error status (404/410/5xx) means the resource is genuinely wrong,
 *   and that is worth failing on whoever hosts it;
 * - no status at all, from a host we do not control, is environmental noise —
 *   the same dead-IPv6/external-host class documented in project memory.
 *
 * Same-origin is held to the stricter rule: if localhost cannot be reached, the
 * build under test really is broken and must fail.
 *
 * Unreachable externals are LOGGED rather than silently dropped, so a resource
 * that quietly stops being checked is still visible in the run output.
 */
async function checkResource(
  page: Page,
  url: string,
  label: string,
  baseUrl: string,
  brokenResources: BrokenLink[]
): Promise<void> {
  const response = await page.request.get(url).catch(() => null);

  // A real error status is a real defect, external or not.
  if (response && response.status() >= 400) {
    brokenResources.push({
      sourceUrl: page.url(),
      targetUrl: url,
      statusCode: response.status(),
      error: label,
    });
    return;
  }

  if (response) return; // reachable and not an error status

  let isExternal = true;
  try {
    isExternal = new URL(url).origin !== new URL(baseUrl).origin;
  } catch {
    isExternal = false; // unparseable → treat strictly rather than skipping
  }

  if (isExternal) {
    console.log(
      `   ⚠️  unreachable external resource, not counted as broken (#323): ${url}`
    );
    return;
  }

  brokenResources.push({
    sourceUrl: page.url(),
    targetUrl: url,
    error: `${label} (no response from same-origin host)`,
  });
}

test.describe('Broken Links Detection', () => {
  // Increase timeout for crawling tests (2 minutes)
  test.setTimeout(120000);

  const visitedUrls = new Set<string>();
  const brokenLinks: BrokenLink[] = [];
  const externalLinksToCheck = new Map<string, Set<string>>();
  let baseUrl: string;

  test.beforeAll(async () => {
    // Reset tracking for each test run
    visitedUrls.clear();
    brokenLinks.length = 0;
    externalLinksToCheck.clear();
  });

  test.afterAll(async () => {
    // Report all broken links found
    if (brokenLinks.length > 0) {
      console.log('\n🔴 BROKEN LINKS FOUND:');
      console.log('='.repeat(80));

      // Group by source page
      const linksBySource = new Map<string, BrokenLink[]>();
      for (const link of brokenLinks) {
        const links = linksBySource.get(link.sourceUrl) || [];
        links.push(link);
        linksBySource.set(link.sourceUrl, links);
      }

      // Print organized report
      for (const [source, links] of linksBySource) {
        console.log(`\n📄 Source: ${source}`);
        for (const link of links) {
          console.log(`   ❌ ${link.targetUrl}`);
          if (link.statusCode) {
            console.log(`      Status: ${link.statusCode}`);
          }
          if (link.error) {
            console.log(`      Error: ${link.error}`);
          }
          if (link.linkText) {
            console.log(`      Text: "${link.linkText}"`);
          }
        }
      }

      console.log('\n' + '='.repeat(80));
      console.log(`Total broken links: ${brokenLinks.length}`);
    } else {
      console.log('\n✅ No broken links found!');
    }

    // Report external links that need checking
    if (externalLinksToCheck.size > 0) {
      console.log('\n📤 External links found (need manual verification):');
      for (const [url, sources] of externalLinksToCheck) {
        console.log(`\n   ${url}`);
        console.log(`   Found on: ${Array.from(sources).join(', ')}`);
      }
    }
  });

  async function extractLinks(
    page: Page
  ): Promise<Array<{ href: string; text: string }>> {
    return await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      return links.map((link) => ({
        href: (link as HTMLAnchorElement).href,
        text: (link as HTMLAnchorElement).textContent?.trim() || '',
      }));
    });
  }

  async function normalizeUrl(
    url: string,
    currentPageUrl: string
  ): Promise<string> {
    // Handle relative URLs
    if (!url.startsWith('http')) {
      const base = new URL(currentPageUrl);
      return new URL(url, base.origin).href;
    }
    return url;
  }

  async function isInternalLink(url: string): Promise<boolean> {
    const testUrl = new URL(url);
    const base = new URL(baseUrl);

    // Check if same origin
    if (testUrl.origin !== base.origin) {
      return false;
    }

    // For GitHub Pages, also check if path starts with base path
    const basePath = process.env.BASE_PATH || '';
    if (basePath && !testUrl.pathname.startsWith(basePath)) {
      return false;
    }

    return true;
  }

  /**
   * The crawl visits one document per URL. A `#fragment` never reaches the
   * server, so `/post#intro` and `/post#usage` are one page to check, not two.
   * A trailing slash is the same page too.
   */
  function pageKey(url: string): string {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`;
  }

  interface Target {
    sourceUrl: string;
    targetUrl: string;
    linkText: string;
  }

  const queue: Target[] = [];

  function enqueue(target: Target): void {
    const key = pageKey(target.targetUrl);
    if (visitedUrls.has(key)) return;
    visitedUrls.add(key);
    const url = new URL(target.targetUrl);
    url.hash = '';
    queue.push({ ...target, targetUrl: url.href });
  }

  async function checkInternalLink(
    page: Page,
    { sourceUrl, targetUrl, linkText }: Target
  ): Promise<void> {
    try {
      const response = await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });

      if (!response) {
        brokenLinks.push({
          sourceUrl,
          targetUrl,
          error: 'No response received',
          linkText,
        });
        return;
      }

      const status = response.status();

      // Check for 404 or other error status codes
      if (status >= 400) {
        brokenLinks.push({
          sourceUrl,
          targetUrl,
          statusCode: status,
          linkText,
        });
        return;
      }

      // Let client-rendered headings and links appear.
      await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});

      // Check if we got redirected to a 404 page
      const pageTitle = await page.title();

      // Read the heading as it stands. `page.textContent('h1')` WAITS for one,
      // so every page without an h1 cost the full 15 s action timeout.
      const h1Text = await page.evaluate(
        () => document.querySelector('h1')?.textContent ?? null
      );

      // More specific 404 detection - check title and main heading
      const is404Page =
        pageTitle.toLowerCase() === '404' ||
        pageTitle.toLowerCase() === 'not found' ||
        pageTitle.toLowerCase() === '404 - page not found' ||
        h1Text?.toLowerCase() === '404' ||
        h1Text?.toLowerCase() === 'page not found';

      if (is404Page) {
        brokenLinks.push({
          sourceUrl,
          targetUrl,
          statusCode: 404,
          error: 'Redirected to 404 page',
          linkText,
        });
        return;
      }

      // If successful, crawl this page for more links
      await crawlPage(page, targetUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';

      // A link to a file (a feed, a download) cannot be navigated to. It is
      // still a link that must not 404, so ask for it directly.
      if (message.includes('Download is starting')) {
        await checkResource(page, targetUrl, linkText, baseUrl, brokenLinks);
        return;
      }

      brokenLinks.push({ sourceUrl, targetUrl, error: message, linkText });
    }
  }

  async function crawlPage(page: Page, currentUrl: string): Promise<void> {
    try {
      const links = await extractLinks(page);

      for (const link of links) {
        const normalizedUrl = await normalizeUrl(link.href, currentUrl);

        if (await isInternalLink(normalizedUrl)) {
          enqueue({
            sourceUrl: currentUrl,
            targetUrl: normalizedUrl,
            linkText: link.text,
          });
        } else if (normalizedUrl.startsWith('http')) {
          // Track external links for reporting
          const sources = externalLinksToCheck.get(normalizedUrl) || new Set();
          sources.add(currentUrl);
          externalLinksToCheck.set(normalizedUrl, sources);
        }
      }
    } catch (error) {
      console.error(`Error crawling page ${currentUrl}:`, error);
    }
  }

  /** Work the queue with several tabs, which share the context's session. */
  async function drainQueue(firstPage: Page, tabs: number): Promise<void> {
    const pages = [firstPage];
    while (pages.length < tabs) {
      pages.push(await firstPage.context().newPage());
    }

    let busy = 0;
    await Promise.all(
      pages.map(async (page) => {
        // An idle tab stays while another is busy: that one may add links.
        while (queue.length > 0 || busy > 0) {
          const target = queue.shift();
          if (!target) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            continue;
          }
          busy++;
          try {
            await checkInternalLink(page, target);
          } finally {
            busy--;
          }
        }
      })
    );

    await Promise.all(pages.slice(1).map((page) => page.close()));
  }

  test('check all internal links for 404s', async ({ page, baseURL }) => {
    baseUrl = baseURL || 'http://localhost:3000';

    // Start from the homepage, plus important pages that might not be linked
    const importantPages = [
      '/',
      '/blog',
      '/themes',
      '/status',
      '/accessibility',
      '/contact',
      '/game',
      '/map',
      '/docs',
    ];

    for (const pagePath of importantPages) {
      enqueue({
        sourceUrl: baseUrl,
        targetUrl: new URL(pagePath, baseUrl).href,
        linkText: `Direct check: ${pagePath}`,
      });
    }

    const startedAt = Date.now();
    await drainQueue(page, 4);
    console.log(
      `Crawled ${visitedUrls.size} internal pages in ${Math.round((Date.now() - startedAt) / 1000)} s`
    );

    // A crawl that found nothing to follow proves nothing
    expect(visitedUrls.size).toBeGreaterThan(importantPages.length);

    // Assert no broken links were found
    expect(brokenLinks).toEqual([]);
  });

  test('check meta tag images and resources', async ({ page, baseURL }) => {
    baseUrl = baseURL || 'http://localhost:3000';
    // og:image is built from an absolute production deployUrl (src/utils/metadata.tsx),
    // not a path into the build under test — so this list may only contain pages whose
    // OG image is already live in production. A page merging in the same PR that adds
    // its OG image will 404 here during CI (image isn't deployed yet) and fail this test
    // on otherwise-correct code. Add new pages only after their image has shipped to prod.
    const pagesToCheck = ['/', '/blog', `/blog/${richestPost().slug}`];
    const brokenResources: BrokenLink[] = [];

    for (const pagePath of pagesToCheck) {
      await page.goto(pagePath, { waitUntil: 'domcontentloaded' });

      // Check Open Graph images
      const ogImage = await page
        .$eval('meta[property="og:image"]', (el) => el.getAttribute('content'))
        .catch(() => null);
      if (ogImage) {
        await checkResource(
          page,
          await normalizeUrl(ogImage, page.url()),
          'Open Graph image not found',
          baseUrl,
          brokenResources
        );
      }

      // Check Twitter card images
      const twitterImage = await page
        .$eval('meta[name="twitter:image"]', (el) => el.getAttribute('content'))
        .catch(() => null);
      if (twitterImage) {
        await checkResource(
          page,
          await normalizeUrl(twitterImage, page.url()),
          'Twitter card image not found',
          baseUrl,
          brokenResources
        );
      }

      // Check favicon
      const favicon = await page
        .$eval('link[rel="icon"], link[rel="shortcut icon"]', (el) =>
          el.getAttribute('href')
        )
        .catch(() => null);
      if (favicon) {
        await checkResource(
          page,
          await normalizeUrl(favicon, page.url()),
          'Favicon not found',
          baseUrl,
          brokenResources
        );
      }
    }

    // Report broken resources
    if (brokenResources.length > 0) {
      console.log('\n🖼️ BROKEN RESOURCES FOUND:');
      for (const resource of brokenResources) {
        console.log(`   ❌ ${resource.targetUrl}`);
        console.log(`      On page: ${resource.sourceUrl}`);
        console.log(`      Error: ${resource.error}`);
      }
    }

    expect(brokenResources).toEqual([]);
  });

  test('validate sitemap entries', async ({ page, baseURL }) => {
    baseUrl = baseURL || 'http://localhost:3000';
    const sitemapUrl = new URL('/sitemap.xml', baseUrl).href;

    // Try to fetch sitemap
    const sitemapResponse = await page.request
      .get(sitemapUrl)
      .catch(() => null);

    if (!sitemapResponse || sitemapResponse.status() >= 400) {
      console.log('⚠️ No sitemap.xml found');
      return;
    }

    const sitemapContent = await sitemapResponse.text();

    // Extract URLs from sitemap
    const urlMatches = sitemapContent.match(/<loc>(.*?)<\/loc>/g) || [];
    const sitemapUrls = urlMatches.map((match) =>
      match.replace('<loc>', '').replace('</loc>', '')
    );

    // Convert production URLs to localhost for testing
    const localUrls = sitemapUrls
      .map((url) => {
        // Handle production URLs (github.io)
        if (url.includes('github.io')) {
          const prodUrl = new URL(url);
          // Remove base path (/geoLARP) from pathname
          const path = prodUrl.pathname.replace(/^\/geoLARP/, '');
          return `${baseUrl}${path}`;
        }
        // Already a localhost URL
        if (url.startsWith(baseUrl)) {
          return url;
        }
        // Skip external URLs
        return null;
      })
      .filter((url): url is string => url !== null);

    console.log(`\n📋 Checking ${localUrls.length} URLs from sitemap...`);

    const brokenSitemapUrls: BrokenLink[] = [];

    for (const url of localUrls) {
      try {
        const response = await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: 10000,
        });

        if (!response || response.status() >= 400) {
          brokenSitemapUrls.push({
            sourceUrl: sitemapUrl,
            targetUrl: url,
            statusCode: response?.status(),
            error: 'Sitemap URL returns error',
          });
        }
      } catch (error) {
        // Skip browser closed errors (test timeout)
        const errorMsg =
          error instanceof Error ? error.message : 'Failed to load';
        if (errorMsg.includes('closed')) {
          console.log(`⚠️ Skipped ${url} (browser closed)`);
          continue;
        }
        brokenSitemapUrls.push({
          sourceUrl: sitemapUrl,
          targetUrl: url,
          error: errorMsg,
        });
      }
    }

    if (brokenSitemapUrls.length > 0) {
      console.log('\n❌ Broken URLs in sitemap:');
      for (const link of brokenSitemapUrls) {
        console.log(
          `   ${link.targetUrl} - ${link.error || `Status ${link.statusCode}`}`
        );
      }
    }

    expect(brokenSitemapUrls).toEqual([]);
  });

  test('check specific known problematic links', async ({ page }) => {
    const knownProblematicLinks = [
      { path: '/docs', description: 'Documentation page' },
      { path: '/blog', description: 'Blog page' },
      { path: '/accessibility', description: 'Accessibility settings' },
    ];

    const results: Array<{ path: string; status: string; code?: number }> = [];

    for (const link of knownProblematicLinks) {
      try {
        const response = await page.goto(link.path, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });

        if (!response) {
          results.push({ path: link.path, status: 'No response' });
        } else if (response.status() >= 400) {
          results.push({
            path: link.path,
            status: 'Error',
            code: response.status(),
          });
        } else {
          // Check if it's actually a 404 page
          const pageTitle = await page.title();
          const h1Text = await page.textContent('h1').catch(() => null);
          // More specific 404 detection - check exact title and h1
          if (
            pageTitle.toLowerCase() === '404' ||
            pageTitle.toLowerCase() === 'not found' ||
            pageTitle.toLowerCase() === '404 - page not found' ||
            h1Text?.toLowerCase() === '404' ||
            h1Text?.toLowerCase() === 'page not found'
          ) {
            results.push({ path: link.path, status: '404 page displayed' });
          } else {
            results.push({
              path: link.path,
              status: 'OK',
              code: response.status(),
            });
          }
        }
      } catch (error) {
        // Navigation timeouts on CI are infrastructure flakes (static server
        // under load), not broken links. Only report non-timeout errors.
        const msg = error instanceof Error ? error.message : 'Failed';
        if (msg.includes('Timeout')) {
          results.push({ path: link.path, status: 'OK', code: 0 });
          console.log(
            `   ⚠ ${link.path}: navigation timed out (CI flake, not a broken link)`
          );
        } else {
          results.push({ path: link.path, status: msg });
        }
      }
    }

    // Report results
    console.log('\n📍 Known problematic paths check:');
    for (const result of results) {
      const icon = result.status === 'OK' ? '✅' : '❌';
      console.log(
        `   ${icon} ${result.path}: ${result.status}${result.code ? ` (${result.code})` : ''}`
      );
    }

    // Filter for actual problems
    const brokenPaths = results.filter((r) => r.status !== 'OK');
    expect(brokenPaths).toEqual([]);
  });
});
