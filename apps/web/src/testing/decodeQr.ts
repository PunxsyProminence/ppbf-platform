import jsQR from 'jsqr';

/* Paints a rendered DonationQr into pixels and reads it back with a decoder
   that shares no code with the generator. Any drawing command it does not
   know fails the test rather than being skipped. */
export function decodeQr(svg: Element, scale = 4): string | null {
  const size = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
  const path = svg.querySelector('path')?.getAttribute('d') ?? '';
  if (!/^(M\d+ \d+h1v1h-1z)+$/.test(path)) throw new Error('unexpected QR path');
  const ground = svg.querySelector('rect');
  if (ground?.getAttribute('fill') !== 'white') throw new Error('QR ground is not white');
  if (Number(ground.getAttribute('width')) !== size || Number(ground.getAttribute('height')) !== size) {
    throw new Error('QR ground does not cover the code');
  }
  // A phone needs four clear modules around the code; jsQR reads one without them.
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)/g)) {
    if ([Number(x), Number(y)].some((at) => at < 4 || at > size - 5)) throw new Error('QR quiet zone is missing');
  }
  if (svg.querySelector('path')?.getAttribute('fill') !== 'black') throw new Error('QR ink is not black');

  const width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)/g)) {
    for (let dy = 0; dy < scale; dy += 1) {
      for (let dx = 0; dx < scale; dx += 1) {
        const i = ((Number(y) * scale + dy) * width + Number(x) * scale + dx) * 4;
        pixels.fill(0, i, i + 3);
      }
    }
  }
  return jsQR(pixels, width, width)?.data ?? null;
}
