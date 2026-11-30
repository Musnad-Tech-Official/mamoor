import type { SemanticColors } from './colors.ts';

type Pair = readonly [keyof SemanticColors, keyof SemanticColors, number];

export const contrastPairs: readonly Pair[] = [
  ['text', 'background', 4.5],
  ['text', 'surface', 4.5],
  ['secondaryText', 'background', 4.5],
  ['secondaryText', 'surface', 4.5],
  ['onAction', 'action', 4.5],
  ['onSecondaryAction', 'secondaryAction', 4.5],
  ['onHero', 'hero', 4.5],
  ['onAttendance', 'present', 4.5],
  ['onAttendance', 'absent', 4.5],
  ['onAttendance', 'late', 4.5],
  ['onAttendance', 'excused', 4.5],
  ['onUnmarked', 'unmarked', 4.5],
  ['focus', 'background', 3],
  ['focus', 'surface', 3],
  ['border', 'background', 3],
  ['border', 'surface', 3],
  ['action', 'background', 3],
  ['action', 'surface', 3],
];

function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error('Expected a six-digit hex color');
  }
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    if (value <= 0.04045) return value / 12.92;
    return ((value + 0.055) / 1.055) ** 2.4;
  });
  return (
    0.2126 * (channels[0] ?? 0) +
    0.7152 * (channels[1] ?? 0) +
    0.0722 * (channels[2] ?? 0)
  );
}

export function contrastRatio(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
