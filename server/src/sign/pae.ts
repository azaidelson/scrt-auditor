/**
 * DSSE Pre-Authentication Encoding (PAE):
 *   "DSSEv1" SP LEN(type) SP type SP LEN(payload) SP payload
 * where SP is a single ASCII space and LEN is the ASCII-decimal BYTE length.
 * The signature is computed over this, never over the raw JSON, so verification
 * signs the exact decoded payload bytes and never re-canonicalizes.
 */
export function preAuthEncoding(payloadType: string, payload: Buffer): Buffer {
  const typeBuf = Buffer.from(payloadType, "utf8");
  const prefix = Buffer.from(
    `DSSEv1 ${typeBuf.length} ${payloadType} ${payload.length} `,
    "utf8",
  );
  return Buffer.concat([prefix, payload]);
}
