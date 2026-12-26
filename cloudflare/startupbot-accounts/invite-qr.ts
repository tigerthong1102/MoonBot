import QRCode from "qrcode-terminal/vendor/QRCode/index.js";
import { Buffer } from "node:buffer";
import { crc32, deflateSync } from "node:zlib";

function uint(n: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(n);
  return bytes;
}
function chunk(type: string, data: Uint8Array = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([uint(data.length), body, uint(crc32(body))]);
}

// Generate the QR locally from the exact URL on the signup button.
export function invitationQR(url: string) {
  const qr = new QRCode(-1, 0); // Automatic version, correction level M.
  qr.addData(url);
  qr.make();
  const size = qr.getModuleCount();
  const width = (size + 8) * 4;
  const pixels = Buffer.alloc((width + 1) * width, 255);
  for (let y = 0; y < width; y++) {
    pixels[(width + 1) * y] = 0;
    if (y < 16 || y >= width - 16) continue;
    for (let x = 16; x < width - 16; x++)
      if (qr.isDark((y >> 2) - 4, (x >> 2) - 4)) pixels[(width + 1) * y + 1 + x] = 0;
  }
  const header = Buffer.concat([uint(width), uint(width), Buffer.from([8, 0, 0, 0, 0])]);
  return new Uint8Array(Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)), chunk("IEND"),
  ]));
}
