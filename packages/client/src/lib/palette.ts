/**
 * The current value of a palette token, for code that needs a real color instead of `var()` (an xterm
 * theme, a framed document).
 */
export function paletteColor(token: `--${string}`): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(token)
    .trim();
}
