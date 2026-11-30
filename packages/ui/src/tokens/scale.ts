export const spacing = [4, 8, 12, 16, 24, 32, 48, 64] as const;
export const radii = [6, 8, 12, 16, 24] as const;
export const control = { height: 48, touchTarget: 48 } as const;
export const icons = [16, 20, 24, 32] as const;
export const typeScale = {
  heading1: 28,
  heading2: 24,
  heading3: 20,
  body: 16,
  secondary: 14,
} as const;
export const elevation = {
  none: 0,
  low: { elevation: 1, shadowOpacity: 0.08, shadowRadius: 4 },
} as const;
export const motion = { short: 150, reduced: 0 } as const;
