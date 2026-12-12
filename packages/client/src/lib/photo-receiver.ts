import qrcode from "qrcode-generator";

/** The iCloud link that adds the "Send to zashiki" Shortcut on an iPhone; null until it is published. */
export const PHOTO_SHORTCUT_URL: string | null = null;

/**
 * What the Shortcut reads from the setup QR code on its first run: where to send and the token.
 * The Shortcut keeps it as a dictionary, so the keys are part of its contract.
 */
export function photoSetupText(url: string, token: string): string {
  return JSON.stringify({ url, token });
}

/** The dark modules of a QR code for the text, row by row. */
export function qrModules(text: string): boolean[][] {
  const code = qrcode(0, "M");
  code.addData(text, "Byte");
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => code.isDark(row, col)),
  );
}
