import { useMemo } from "react";
import { encodeQr, qrPath } from "./qr.ts";

/**
 * A scannable QR code as an inline SVG. Always black on white (scanners need that contrast, even in dark mode) with the
 * standard 4-module quiet zone. If the text is too long to encode, nothing is drawn (callers show the text instead).
 */
export function QrCode({ value, label, size = 224 }: { value: string; label: string; size?: number }) {
  const q = useMemo(() => { try { return encodeQr(value); } catch { return null; } }, [value]);
  if (!q) return null;
  const n = q.size + 8;
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="qr">
      <rect width={n} height={n} fill="#fff" />
      <path d={qrPath(q)} fill="#000" />
    </svg>
  );
}
