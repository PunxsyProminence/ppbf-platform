import qrcode from "qrcode-generator";

/* A QR code drawn as SVG from the link itself, so no image of a donation link
   is ever committed. Black on white with the four-module quiet zone whatever
   the theme: a phone camera has to read it off a tablet or off paper. */
const QUIET = 4;

export default function DonationQr({ link, label, className }: { link: string; label: string; className?: string }) {
  const qr = qrcode(0, "M");
  qr.addData(link);
  qr.make();

  const modules = qr.getModuleCount();
  const size = modules + QUIET * 2;
  let path = "";
  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (qr.isDark(row, col)) path += `M${col + QUIET} ${row + QUIET}h1v1h-1z`;
    }
  }

  return (
    <svg
      role="img"
      aria-label={`QR code: ${label}`}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width={size} height={size} fill="white" />
      <path d={path} fill="black" />
    </svg>
  );
}
