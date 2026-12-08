import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { stripMetadata } from "../src/admin/upload-image.ts";

/** `jpg` with a standalone TEM marker and 0xFF fill bytes right after SOI, in front of every segment. */
function withFillAndTem(jpg: Buffer): Buffer {
  return Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0x01, 0xff, 0xff]), jpg.subarray(2)]);
}

describe("stripMetadata on JPEG fill bytes and standalone markers", () => {
  it("still finds and drops the EXIF segment after them, and the image decodes the same", async () => {
    const base = await sharp({ create: { width: 48, height: 24, channels: 3, background: "#2a6" } })
      .jpeg()
      .withExif({ IFD0: { Copyright: "secret-gps-like-data" } })
      .toBuffer();
    const jpg = withFillAndTem(base);
    expect(Buffer.compare(await sharp(jpg).raw().toBuffer(), await sharp(base).raw().toBuffer())).toBe(0);
    const clean = stripMetadata(jpg, "jpeg");
    expect(Buffer.from(clean).includes("secret-gps-like-data")).toBe(false);
    const m = await sharp(clean).metadata();
    expect([m.width, m.height, m.exif]).toEqual([48, 24, undefined]);
    expect(Buffer.compare(await sharp(clean).raw().toBuffer(), await sharp(base).raw().toBuffer())).toBe(0);
  });
});
