import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contrastPairs,
  contrastRatio,
  control,
  icons,
  motion,
  palette,
  radii,
  spacing,
  themes,
  typeScale,
} from '@mamoor/ui';

test('approved palette and semantic mapping', () => {
  assert.deepEqual(palette, {
    forest: '#153F32',
    emerald: '#3B7151',
    teal: '#335C5A',
    gold: '#C3A66B',
    earth: '#805C35',
    beige: '#F5EFE3',
    ivory: '#FFFCF5',
    charcoal: '#282A24',
    mutedBrown: '#665A49',
    olive: '#68783B',
    sand: '#D5C2A2',
    sage: '#315C48',
    darkBackground: '#18231E',
    darkSurface: '#202E27',
    darkAction: '#A9C8B4',
    darkText: '#EDE5D5',
    darkSecondary: '#BEB5A5',
    darkDecoration: '#89785F',
    darkHero: '#263D31',
    absent: '#9B2C2C',
    late: '#815016',
    excused: '#275C78',
  });
  assert.deepEqual(
    [
      themes.light.background,
      themes.light.surface,
      themes.light.action,
      themes.light.text,
      themes.light.secondaryText,
    ],
    ['#F5EFE3', '#FFFCF5', '#153F32', '#282A24', '#665A49'],
  );
  assert.deepEqual(
    [
      themes.dark.background,
      themes.dark.surface,
      themes.dark.action,
      themes.dark.text,
      themes.dark.secondaryText,
    ],
    ['#18231E', '#202E27', '#A9C8B4', '#EDE5D5', '#BEB5A5'],
  );
  assert.deepEqual(Object.keys(themes.light), Object.keys(themes.dark));
});

test('approved layout and type scale', () => {
  assert.deepEqual(spacing, [4, 8, 12, 16, 24, 32, 48, 64]);
  assert.deepEqual(radii, [6, 8, 12, 16, 24]);
  assert.deepEqual(control, { height: 48, touchTarget: 48 });
  assert.deepEqual(icons, [16, 20, 24, 32]);
  assert.deepEqual(Object.values(typeScale), [28, 24, 20, 16, 14]);
  assert.equal(motion.reduced, 0);
});

test('WCAG contrast formula and every declared pair', (t) => {
  assert.equal(contrastRatio('#000000', '#FFFFFF'), 21);
  assert.equal(contrastRatio('#FFFFFF', '#FFFFFF'), 1);
  for (const [name, theme] of Object.entries(themes)) {
    for (const [fg, bg, threshold] of contrastPairs) {
      const ratio = contrastRatio(theme[fg], theme[bg]);
      t.diagnostic(name + ' ' + fg + '/' + bg + ': ' + ratio.toFixed(3));
      assert.ok(ratio >= threshold, name + ' ' + fg + '/' + bg);
    }
  }
});
