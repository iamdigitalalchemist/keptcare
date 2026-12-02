// GSM-7 basic set plus the extension characters that count double.
const GSM7 = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€";

/** How many SMS parts a message is billed as: 160/153 chars (GSM-7) or 70/67 (Unicode, e.g. emoji). */
export function smsParts(text: string): number {
  let gsmLength = 0;
  let unicode = false;
  for (const ch of text) {
    if (GSM7.includes(ch)) gsmLength += 1;
    else if (GSM7_EXT.includes(ch)) gsmLength += 2;
    else unicode = true;
  }
  if (unicode) {
    const units = text.length; // UCS-2: an emoji is two units
    return units <= 70 ? 1 : Math.ceil(units / 67);
  }
  return gsmLength <= 160 ? 1 : Math.ceil(gsmLength / 153);
}
