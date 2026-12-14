import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { waitForLoadStateOrGiveUp } from './utils/settle';
import {
  measureNullRatioNodes,
  VENDOR_EXCLUDED,
} from './utils/contrast-fallback';
import { LOCATION_FREE_MODES } from '@/components/game/CharacterPlay/playModes';

/**
 * THE GAME STARTS ON THE DEVICE'S LOCATION. The zone and grid modes are archived
 * (playModes.ts; the owner, 2026-10-10: "if you don't want to share your location
 * don't play"), so a test that needs an encounter takes a fix first, from this
 * emulated position in downtown Chattanooga.
 */
test.use({
  geolocation: { latitude: 35.0456, longitude: -85.3097, accuracy: 5 },
  permissions: ['geolocation'],
});

async function locate(page: Page): Promise<void> {
  if (LOCATION_FREE_MODES) return;
  // The button sits inside the "Where you are" disclosure, and Playwright will not
  // click into a closed <details>.
  await page.evaluate(() => {
    for (const d of Array.from(document.querySelectorAll('details'))) {
      if ((d.textContent ?? '').includes('Get my location')) d.open = true;
    }
  });
  await page.getByRole('button', { name: 'Get my location' }).click();
  await expect(
    page.getByRole('status', { name: 'Location status' })
  ).toContainText('You are here', { timeout: 15000 });
}

/**
 * WCAG AAA on the PLAYED state of /character.
 *
 * WHY THIS SPEC EXISTS AT ALL. `color-contrast.spec.ts` sweeps routes as an
 * anonymous first-time visitor. On /character that is the character-creation
 * form and nothing else — the sheet, the encounter badges, the wild-die chip
 * and the outcome line are all behind a character existing in `localStorage`,
 * so a route sweep can never reach them. A green check there says "the form is
 * clean", which is not what anyone reads it as.
 *
 * WHY IT DOES NOT USE `color-contrast-enhanced`. That rule is INERT in
 * axe-core 4.10.2. Measured here on a bare `<p>` appended to `<body>` at
 * #9a9a9a on #bcbcbc, 13px normal weight — a 1.48:1 ratio:
 *
 *   color-contrast (AA)  -> 1 violation, expectedContrastRatio "4.5:1"
 *   color-contrast-enhanced -> 0 violations, 1 PASS,
 *                              "Element has sufficient color contrast of 1.4817"
 *
 * The AAA rule's `data` carries only `contrastRatio` — no `expectedContrastRatio`,
 * no `fgColor`/`bgColor` — i.e. it measures and then never compares. Forcing
 * `rules: { 'color-contrast-enhanced': { enabled: true } }` changes nothing.
 *
 * So AAA is derived here from the rule that does work: run `color-contrast`,
 * take its measured ratio for EVERY node (passes included — it reports full
 * data on those), and apply the AAA thresholds ourselves. Null-ratio nodes go
 * through the same canvas fallback the route sweep uses (#459), because text
 * over a gradient is most of this UI.
 */
const axeSource = readFileSync(
  require.resolve('axe-core/axe.min.js', {
    paths: [dirname(require.resolve('jest-axe'))],
  }),
  'utf8'
);

interface ContrastData {
  contrastRatio?: number | null;
  fgColor?: string;
  bgColor?: string;
  fontSize?: string;
  fontWeight?: string;
}
interface AxeNode {
  target?: string[];
  html?: string;
  any?: Array<{ data?: ContrastData }>;
}
interface AxeResults {
  violations: Array<{ id: string; nodes: AxeNode[] }>;
  passes?: Array<{ id: string; nodes: AxeNode[] }>;
}

const THEMES = ['geolarp-light', 'geolarp-dark'] as const;

/**
 * A fixed character, so a failure is reproducible rather than a draw that
 * happened to be unlucky. Shape matches `Character` in
 * `src/lib/geolarp/character.ts`.
 */
const CHARACTER = {
  version: 1,
  name: 'Ada Wren',
  attributes: {
    Strength: { dice: 4, pips: 0 },
    Agility: { dice: 3, pips: 0 },
    Intellect: { dice: 3, pips: 0 },
    Spirit: { dice: 3, pips: 0 },
    Luck: { dice: 2, pips: 0 },
  },
  skills: {
    Brawl: { dice: 5, pips: 0 },
    Search: { dice: 4, pips: 1 },
    Stealth: { dice: 4, pips: 2 },
  },
  characterPoints: 5,
  created: '2026-08-26T12:00:00.000Z',
};

/**
 * FORCE EVERY DISCLOSURE OPEN, AND REPORT HOW MANY ARE NOW OPEN.
 *
 * axe walks the rendered accessibility tree, and a closed `<details>` hides
 * its contents from that tree entirely. So collapsing prose behind a
 * disclosure — which is most of what the verbosity pass did to this page —
 * removes that prose from the AAA lane with no failure, no diff, and no
 * mention anywhere. The check stays green by measuring less of the page.
 *
 * Playwright's locators respect the closed state too, which is the other
 * half: a control that moves inside a disclosure stops being clickable rather
 * than being reported missing.
 *
 * IT COUNTS DISCLOSURES THAT ARE OPEN, NOT ONES THAT EXIST — and that
 * distinction was found by breaking this helper on purpose rather than by
 * reading it. Neutered so it opened nothing, a count of `all.length` still
 * returned 3, the floor below stayed green, and the two contrast tests went on
 * measuring a collapsed page: the precise failure this guard exists to
 * prevent, produced by the guard.
 *
 * The floor follows `mobile-touch-targets.spec.ts`: never lower it to make a
 * run pass. If a disclosure legitimately goes away, change the number and say
 * why in the diff.
 *
 * IT RETRIES UNTIL THE FLOOR IS MET (#210). Opening them once, immediately
 * after `load`, sometimes found only two: the third `<details>` is added by
 * React once hydration finishes, so the one-shot count raced the re-render and
 * the whole file flaked on its first attempt in three browsers. Retrying the
 * open-and-count reaches the same floor a moment later instead of measuring a
 * page that hydrated mid-count. It still returns the OPEN count, so a helper
 * that stopped opening anything keeps failing rather than passing on
 * `all.length`.
 */
const DISCLOSURE_FLOOR = 3; // the rules primer, "Where you are", the seed footer
const DISCLOSURE_WAIT_MS = 15000;

async function openDisclosures(
  page: import('@playwright/test').Page
): Promise<number> {
  const deadline = Date.now() + DISCLOSURE_WAIT_MS;
  let opened = 0;
  do {
    opened = await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('details'));
      all.forEach((d) => {
        d.open = true;
      });
      return all.filter((d) => d.open).length;
    });
    if (opened >= DISCLOSURE_FLOOR) return opened;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  return opened;
}

/** WCAG AAA: 7:1 normal text, 4.5:1 large text (>=18pt, or >=14pt bold). */
const AAA_NORMAL = 7;
const AAA_LARGE = 4.5;

function requiredRatio(fontSizePt: number, bold: boolean): number {
  const isLarge = fontSizePt >= 18 || (bold && fontSizePt >= 14);
  return isLarge ? AAA_LARGE : AAA_NORMAL;
}

/** axe reports fontSize as e.g. "9.8pt (13px)". */
function parsePt(fontSize: string | undefined): number {
  const m = /([\d.]+)pt/.exec(fontSize ?? '');
  return m ? parseFloat(m[1]) : 12;
}

async function runContrastRule(page: import('@playwright/test').Page) {
  await page.evaluate(axeSource);
  return page.evaluate<AxeResults>(async () => {
    const w = window as unknown as {
      __shAxeRun?: Promise<AxeResults>;
      axe: { run: (d: Document, o: unknown) => Promise<AxeResults> };
    };
    // Playwright retries an evaluate whose context is destroyed; a second
    // axe.run() throws, so the promise is cached.
    w.__shAxeRun ??= w.axe.run(document, {
      runOnly: { type: 'rule', values: ['color-contrast'] },
      // 'passes' is load-bearing twice over: axe files unmeasurable nodes
      // there with a null ratio (#459), AND every node that clears AA but not
      // AAA is a pass under this rule — which is exactly what we are looking
      // for. Omitting a group also truncates it to a single node.
      resultTypes: ['violations', 'incomplete', 'passes'],
    });
    return w.__shAxeRun;
  });
}

/** Everything on this page below the AAA threshold, measured or re-measured. */
async function contrastFailures(page: import('@playwright/test').Page) {
  // Again here, not only in beforeEach: a re-render between the two would
  // re-collapse them, and the measurement would quietly shrink.
  const opened = await openDisclosures(page);
  expect(opened).toBeGreaterThanOrEqual(DISCLOSURE_FLOOR);
  const results = await runContrastRule(page);

  const allNodes = [...(results.passes ?? []), ...results.violations].flatMap(
    (g) => g.nodes
  );

  const measured = allNodes
    .map((n) => ({ node: n, d: n.any?.[0]?.data }))
    .filter((x) => typeof x.d?.contrastRatio === 'number')
    .map(({ node, d }) => {
      const required = requiredRatio(
        parsePt(d!.fontSize),
        /bold|[7-9]00/.test(String(d!.fontWeight ?? ''))
      );
      return {
        target: node.target?.[0],
        html: node.html?.slice(0, 120),
        fg: d!.fgColor,
        bg: d!.bgColor,
        ratio: d!.contrastRatio,
        required,
        note: 'measured by axe color-contrast, judged against AAA here',
      };
    })
    .filter((r) => (r.ratio as number) < r.required);

  const unmeasured: string[] = allNodes
    .filter((n) => (n.any?.[0]?.data?.contrastRatio ?? null) === null)
    .map((n) => n.target?.[0])
    .filter((t): t is string => typeof t === 'string');

  const fallback = unmeasured.length
    ? await page.evaluate(measureNullRatioNodes, unmeasured)
    : [];

  const fromFallback = fallback
    .filter((r) => r.kind === 'measured' && r.ratio! < r.required!)
    .filter(
      (r) =>
        !VENDOR_EXCLUDED.some(
          (v) =>
            r.selector.includes(v.selectorFragment) ||
            r.signature.includes(v.selectorFragment)
        )
    )
    .map((r) => ({
      target: r.selector,
      html: `${r.signature}  "${r.text}"`,
      fg: r.fg,
      bg: r.bg,
      ratio: r.ratio,
      required: r.required,
      note: `axe reported a PASS with contrastRatio: null (${r.mode})`,
    }));

  return {
    failures: [...measured, ...fromFallback],
    counts: {
      nodes: allNodes.length,
      nullRatio: unmeasured.length,
      reMeasured: fallback.filter((r) => r.kind === 'measured').length,
    },
  };
}

for (const theme of THEMES) {
  test.describe(`WCAG AAA — /character played (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(
        ([t, c]) => {
          window.localStorage.setItem('theme', t as string);
          window.localStorage.setItem('geolarp_character', c as string);
        },
        [theme, JSON.stringify(CHARACTER)] as const
      );
      await page.goto('/character/', { waitUntil: 'domcontentloaded' });
      await waitForLoadStateOrGiveUp(page, 'load');
      // Prove we are past the creation form, or everything below measures it.
      await expect(
        page.getByRole('heading', { name: 'Ada Wren', level: 2 })
      ).toBeVisible({ timeout: 15000 });
      await locate(page);

      // Before any interaction: the mode buttons the grid test clicks now sit
      // inside "Where you are", and Playwright will not click into a closed
      // disclosure.
      const opened = await openDisclosures(page);
      expect(
        opened,
        'fewer open <details> than expected — either a disclosure was removed ' +
          'or this helper stopped opening them, and every AAA figure below is ' +
          'then measured over less of the page than it claims'
      ).toBeGreaterThanOrEqual(DISCLOSURE_FLOOR);
    });

    test('the sheet and the encounter card are AAA', async ({ page }) => {
      const { failures, counts } = await contrastFailures(page);
      expect(failures, JSON.stringify({ counts, failures }, null, 2)).toEqual(
        []
      );
    });

    test('the roller and its dice are AAA', async ({ page }) => {
      await page
        .getByRole('button', { name: /^Search/ })
        .first()
        .click();
      const roll = page.getByRole('button', { name: 'Roll Search' });
      await expect(roll).toBeVisible();
      await roll.click();
      // The outcome line and the dice chips only exist after a roll.
      await expect(
        page.getByRole('status', { name: 'Roll result' })
      ).toBeVisible({ timeout: 15000 });
      await expect(
        page.getByRole('list', { name: 'Dice faces, wild die first' })
      ).toBeVisible();

      const { failures, counts } = await contrastFailures(page);
      expect(failures, JSON.stringify({ counts, failures }, null, 2)).toEqual(
        []
      );
    });

    test('the discard confirmation is AAA', async ({ page }) => {
      // A new surface with a colour role nothing else on this page uses:
      // btn-error. It only exists once "New character" is pressed, so the
      // route sweep can never reach it and neither could the tests above.
      await page.getByRole('button', { name: 'New character' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByRole('button', { name: /Discard and roll a new one/ })
      ).toBeVisible();

      const { failures, counts } = await contrastFailures(page);
      expect(failures, JSON.stringify({ counts, failures }, null, 2)).toEqual(
        []
      );
    });

    test('every sigil ink is legible on the sheet', async ({ page }) => {
      /*
        AXE CANNOT SEE THIS ONE. The sigil is a decorative SVG, so
        `color-contrast` never looks at it — a fill is not text — and a
        decorative graphic is exempt from 1.4.11 besides. It still has to be
        VISIBLE, and "it uses theme roles so it must be fine" is an assumption:
        the theme guarantees `primary-content` on `primary`, and says nothing
        about `primary` on `base-200`.

        Measured instead. All three inks clear 7:1 on both themes today, and
        the light theme does it by 0.01 — which is exactly why this is a test
        and not a note in a commit message.

        Colours are read back through a canvas because `getComputedStyle`
        returns `oklch()` unchanged, and parsing that as RGB is a documented
        way to get confident nonsense out of this repo's contrast probes.
      */
      const INKS = ['fill-primary', 'fill-secondary', 'fill-accent'];
      const ratios = await page.evaluate((inks) => {
        const svg = document.querySelector(
          'svg[aria-hidden="true"][viewBox="0 0 5 5"]'
        ) as SVGElement | null;
        if (!svg) return null;
        const original = svg.getAttribute('class') ?? '';
        const px = (v: string) => {
          const cv = document.createElement('canvas');
          cv.width = cv.height = 1;
          const ctx = cv.getContext('2d')!;
          ctx.fillStyle = v;
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        const lum = (c: number[]) => {
          const t = c.map((v) => {
            const x = v / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * t[0] + 0.7152 * t[1] + 0.0722 * t[2];
        };
        const out: Record<string, number> = {};
        for (const ink of inks) {
          svg.setAttribute('class', original.replace(/fill-\w+/, ink));
          const rect = svg.querySelector('rect');
          if (!rect) continue;
          const a = lum(px(getComputedStyle(rect).fill));
          const b = lum(px(getComputedStyle(svg).backgroundColor));
          out[ink] = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }
        svg.setAttribute('class', original);
        return out;
      }, INKS);

      expect(
        ratios,
        'no decorative 5x5 sigil found on the sheet'
      ).not.toBeNull();
      expect(Object.keys(ratios!).sort()).toEqual([...INKS].sort());
      for (const [ink, ratio] of Object.entries(ratios!)) {
        expect(ratio, `${ink} on the sigil ground`).toBeGreaterThanOrEqual(4.5);
      }
    });

    test('the collapsed prose is inside the measured set', async ({ page }) => {
      // The named negative control for the tests above: it says WHICH prose is
      // supposed to be reachable, so a disclosure that stops opening fails
      // here by name instead of quietly shrinking a contrast figure.
      const inTree = await page.evaluate(() => {
        const hit = (needle: string) =>
          Array.from(document.querySelectorAll('details')).some(
            (d) => d.open && (d.textContent ?? '').includes(needle)
          );
        return {
          primer: hit('There are no turns'),
          where: hit('How the game knows where you are'),
          seed: hit('everyone in this cell today meets the same thing'),
        };
      });
      expect(inTree).toEqual({ primer: true, where: true, seed: true });
    });

    test('the grid-movement controls are AAA', async ({ page }) => {
      test.skip(
        !LOCATION_FREE_MODES,
        'Grid movement is archived (playModes.ts); this runs again when it is back.'
      );
      await page.getByRole('button', { name: 'Grid movement' }).click();
      await expect(
        page.getByRole('group', { name: 'Move one cell' })
      ).toBeVisible();
      const { failures, counts } = await contrastFailures(page);
      expect(failures, JSON.stringify({ counts, failures }, null, 2)).toEqual(
        []
      );
    });
  });
}

/**
 * Horizontal overflow in the PLAYED state.
 *
 * `mobile-horizontal-scroll.spec.ts` sweeps /character too, and passes — but
 * like the contrast sweep it only ever sees the creation form, which is one
 * centred card. The sheet is a two-column grid of five sections carrying
 * monospace dice codes, and the encounter footer prints a seed string that
 * cannot wrap at a space. Those are the parts that can actually overflow, and
 * nothing was looking at them.
 */
test.describe('/character played — no horizontal overflow', () => {
  const WIDTHS = [320, 375, 390, 428];

  for (const width of WIDTHS) {
    test(`fits at ${width}px`, async ({ page }) => {
      await page.addInitScript(
        ([t, c]) => {
          window.localStorage.setItem('theme', t as string);
          window.localStorage.setItem('geolarp_character', c as string);
        },
        ['geolarp-light', JSON.stringify(CHARACTER)] as const
      );
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/character/', { waitUntil: 'domcontentloaded' });
      await waitForLoadStateOrGiveUp(page, 'load');
      await expect(
        page.getByRole('heading', { name: 'Ada Wren', level: 2 })
      ).toBeVisible({ timeout: 15000 });
      await locate(page);

      // Open the roller too — the dice row is the widest thing on the page.
      await page
        .getByRole('button', { name: /^Search/ })
        .first()
        .click();
      const roll = page.getByRole('button', { name: 'Roll Search' });
      await expect(roll).toBeVisible();
      await roll.click();
      await expect(
        page.getByRole('status', { name: 'Roll result' })
      ).toBeVisible({ timeout: 15000 });

      // Widest case: every disclosure open. The seed string is the one piece
      // of text here that cannot wrap at a space, and it now lives inside one
      // — collapsed, it would be measured at zero width and always fit.
      const opened = await openDisclosures(page);
      expect(opened).toBeGreaterThanOrEqual(DISCLOSURE_FLOOR);

      // MEASURE THIS PAGE'S OWN CONTENT, not the document.
      //
      // `src/app/layout.tsx` clips the x axis, so `documentElement.scrollWidth`
      // is pinned to `clientWidth` by construction and can never report
      // anything — `mobile-horizontal-scroll.spec.ts` says exactly that at its
      // top, and carries a whole ancestor-clip excuse system to work around it.
      // Duplicating that here would only re-derive it badly: a first draft did,
      // and what it "caught" was SetupBanner's dismiss button, an app-shell
      // alert that appears solely because a local .env has placeholder Supabase
      // values. That is a misconfigured environment, not this page.
      //
      // So this asserts the narrower thing this spec actually owns: nothing
      // rendered inside <main> sticks out of <main>.
      const overflow = await page.evaluate(() => {
        const main = document.querySelector('main');
        if (!main) return { limit: 0, worst: 0, offenders: ['no <main>'] };
        const limit = main.getBoundingClientRect().right;
        const offenders: string[] = [];
        let worst = limit;
        main.querySelectorAll('*').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0) return;
          if (r.right > limit + 1) {
            worst = Math.max(worst, r.right);
            offenders.push(
              `${el.tagName.toLowerCase()}.${(el.className || '')
                .toString()
                .split(' ')
                .slice(0, 3)
                .join('.')} right=${Math.round(r.right)} > ${Math.round(limit)}`
            );
          }
        });
        return {
          limit: Math.round(limit),
          worst: Math.round(worst),
          offenders: offenders.slice(0, 8),
        };
      });

      expect(overflow.offenders, JSON.stringify(overflow, null, 2)).toEqual([]);

      /*
        TWO COLUMNS, PROVEN BY LAYOUT (#59).

        jsdom cannot do layout, so the component tests can only assert the
        CLASSES are present. Whether two cells actually sit side by side, and
        whether a long skill name clips inside a 112px cell at 320px, is only
        answerable in a real engine — and 320px is precisely where the naive
        version of this change would have broken.
      */
      const cols = await page.evaluate(() => {
        const rows = Array.from(
          document.querySelectorAll(
            'article[aria-labelledby="character-sheet-name"] li > button'
          )
        ) as HTMLElement[];
        const closed = rows.filter(
          (b) => b.getAttribute('aria-expanded') !== 'true'
        );
        const boxes = closed.map((b) => b.getBoundingClientRect());
        // Two cells share a row band when their tops match and their lefts do not.
        const sideBySide = boxes.some((a, i) =>
          boxes.some(
            (b, j) =>
              i !== j &&
              Math.abs(a.top - b.top) < 2 &&
              Math.abs(a.left - b.left) > 8
          )
        );
        return {
          rowCount: rows.length,
          sideBySide,
          shortestRowPx: Math.min(...boxes.map((b) => Math.round(b.height))),
          clipped: closed
            .filter((b) => b.scrollWidth > b.clientWidth + 1)
            .map(
              (b) =>
                `${b.textContent?.trim().slice(0, 20)} ${b.scrollWidth}>${b.clientWidth}`
            ),
        };
      });

      expect(cols.rowCount).toBe(20);
      expect(
        cols.sideBySide,
        `skills are not in two columns at ${width}px`
      ).toBe(true);
      // Never buy width by shrinking the touch target (#396).
      expect(cols.shortestRowPx).toBeGreaterThanOrEqual(44);
      expect(cols.clipped, JSON.stringify(cols, null, 2)).toEqual([]);
    });
  }
});

/**
 * THE GRID IS THE GAME'S PRIMARY CONTROL, AND NO GATE MEASURED IT (#141).
 *
 * `mobile-touch-targets.spec.ts` visits only `/`, and its selector is nav-scoped
 * (`nav button, nav label, a.btn, …`), so it would not see these tiles even if it came
 * here. The sweep above visits `/character` at four widths and asserts horizontal
 * overflow ONLY — not target size, not interactivity.
 *
 * So the route with the game's main control had no gate on whether that control is big
 * enough to hit or able to be hit at all. Both are asserted here, at the narrowest
 * viewport, where a 44px floor is hardest to meet.
 */
test.describe('/character played — the grid is a real control', () => {
  const AAA_MIN = 44;

  test('every tile meets 44px and the six moves are operable buttons', async ({
    page,
  }) => {
    test.skip(
      !LOCATION_FREE_MODES,
      'Grid movement is archived (playModes.ts); this runs again when it is back.'
    );
    await page.addInitScript(
      ([t, c]) => {
        window.localStorage.setItem('theme', t as string);
        window.localStorage.setItem('geolarp_character', c as string);
      },
      ['geolarp-light', JSON.stringify(CHARACTER)] as const
    );
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/character/', { waitUntil: 'domcontentloaded' });
    await waitForLoadStateOrGiveUp(page, 'load');
    await expect(
      page.getByRole('heading', { name: 'Ada Wren', level: 2 })
    ).toBeVisible({ timeout: 15000 });

    // THE SWITCH IS BEHIND A CLOSED DISCLOSURE, which is #139's other half and was
    // confirmed by this very test failing without this line: the grid is rendered
    // outside "Where you are" while the mode buttons that arm it are inside, so the
    // control is visible and the thing that enlivens it is not.
    await openDisclosures(page);

    // Grid movement is not the default mode (#139), so it is switched on explicitly.
    // That is the state this test is about: when the control IS armed, does it work.
    await page.getByRole('button', { name: 'Grid movement' }).click();

    const tiles = page.locator('[data-testid="cell-tile"]');
    await expect(tiles).toHaveCount(7);

    // SIZE. 320px is the narrowest supported width and the hardest place to hold 44px
    // across a 2-3-2 lattice.
    const undersized: string[] = [];
    for (let i = 0; i < 7; i++) {
      const box = await tiles.nth(i).boundingBox();
      if (!box) {
        undersized.push(`tile ${i} has no box`);
        continue;
      }
      if (box.height < AAA_MIN - 1) {
        undersized.push(`tile ${i}: ${Math.round(box.height)}px tall`);
      }
    }
    expect(
      undersized,
      `a tile is below the ${AAA_MIN}px touch floor at 320px`
    ).toEqual([]);

    // OPERABILITY — the assertion that was impossible before #141 gave the two
    // branches distinguishable hooks. Six, not seven: the centre is where you are.
    const operable = page.locator(
      '[data-testid="cell-tile"][data-interactive="true"]'
    );
    await expect(
      operable,
      'the grid rendered seven tiles and none of them can be moved to. Before #141 ' +
        'this was unobservable: both branches emitted the same testid, so counting ' +
        'tiles passed either way.'
    ).toHaveCount(6);

    // And they are real buttons, not divs wearing a data attribute.
    const tagNames = await operable.evaluateAll((els) =>
      els.map((e) => e.tagName)
    );
    expect(new Set(tagNames)).toEqual(new Set(['BUTTON']));
  });

  /**
   * The negative half, and the reason the attribute exists. In the DEFAULT mode nothing
   * is operable — that is #139. This records it rather than blessing it: fix #139 and
   * this goes red, which is the signal to update it.
   */
  test('records that the default mode arms nothing (#139)', async ({
    page,
  }) => {
    await page.addInitScript(
      ([t, c]) => {
        window.localStorage.setItem('theme', t as string);
        window.localStorage.setItem('geolarp_character', c as string);
      },
      ['geolarp-light', JSON.stringify(CHARACTER)] as const
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/character/', { waitUntil: 'domcontentloaded' });
    await waitForLoadStateOrGiveUp(page, 'load');
    await expect(
      page.getByRole('heading', { name: 'Ada Wren', level: 2 })
    ).toBeVisible({ timeout: 15000 });
    await locate(page);

    await expect(page.locator('[data-testid="cell-tile"]')).toHaveCount(7);
    await expect(
      page.locator('[data-testid="cell-tile"][data-interactive="true"]'),
      'the default mode now arms the grid. If #139 was fixed, update this test — it ' +
        'is a record of the old default, not a requirement.'
    ).toHaveCount(0);
  });
});
