/**
 * The name a SHADOW upload is stored under: the server cleans what the
 * browser sent, and the intake page looks for the same cleaned name after a
 * lost answer ("waiver (1).pdf" is stored as "waiver _1_.pdf"). One place, so
 * the two cannot drift apart.
 */
export function splitShadowUploadName(fileName: string): { baseName: string; extension: string } {
  const baseName = fileName.split(/[\\/]/).pop() ?? '';
  const extensionMatch = /(\.[A-Za-z0-9]+)$/.exec(baseName);
  return { baseName, extension: extensionMatch?.[1]?.toLowerCase() ?? '' };
}

export function safeShadowUploadName(fileName: string): string {
  const { baseName, extension } = splitShadowUploadName(fileName);
  const rawStem = baseName.slice(0, Math.max(0, baseName.length - extension.length));
  const safeStem = rawStem
    // Control characters are what this strips, so the pattern names them.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^A-Za-z0-9 _.-]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 160) || 'document';
  return `${safeStem}${extension}`;
}
