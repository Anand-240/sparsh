// Light or dark, as the phone is set. In the Android app the WebView's
// prefers-color-scheme did not follow the phone's dark mode on the test device
// (realme GT 7T, WebView 159), so the native plugin reports it and the page
// sets data-theme on <html>. In a browser the CSS media query does the work.

import { isNativeApp } from './haptics';
import { sparshSense } from './sense';

function apply(dark: boolean) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#10162F' : '#E9EDF7');
}

export function followPhoneTheme(): void {
  if (!isNativeApp()) return;
  const read = () =>
    void sparshSense
      .theme()
      .then((t) => apply(t.dark))
      .catch(() => {
        /* older build without the method: the media query still applies */
      });
  read();
  void sparshSense.addListener('theme', (t) => apply(t.dark)).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) read();
  });
}
