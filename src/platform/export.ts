// Getting the study data off the phone as a CSV file.

import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNativeApp } from './haptics';

/**
 * In the Android app: write the file to the app cache and open the share sheet
 * (mail, Drive, WhatsApp...). In a browser: download it.
 */
export async function exportText(filename: string, text: string): Promise<'shared' | 'downloaded'> {
  if (isNativeApp()) {
    const written = await Filesystem.writeFile({
      path: filename,
      data: text,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    await Share.share({ title: filename, url: written.uri });
    return 'shared';
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
