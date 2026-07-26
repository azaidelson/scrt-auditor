import type { FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { verifyBundle, verifyProof } from "./verify.js";
import { stripLeadingWhitespace } from "../sign/proof.js";

const BODY_LIMIT_BYTES = 25 * 1024 * 1024;
const FILE_SIZE_BYTES = 25 * 1024 * 1024;

const bufferParser = (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
  done(null, body);

/** Dispatches a raw buffer body: a zip (PK magic at byte 0), else a proof.json
 * ('{' after any leading BOM/whitespace). readProof re-strips before parsing. */
async function verifyBuffer(body: Buffer) {
  if (body.length >= 4 && body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04) {
    return { ok: true as const, result: await verifyBundle(body) };
  }
  const trimmed = stripLeadingWhitespace(body);
  if (trimmed.length >= 1 && trimmed[0] === 0x7b /* '{' */) {
    return { ok: true as const, result: await verifyProof(trimmed) };
  }
  return { ok: false as const };
}

/**
 * PUBLIC verification endpoint, registered in its OWN encapsulated scope.
 * Accepts: (a) multipart/form-data with a `proof` part and optional `pdf` part;
 * (b) a raw buffer (zip or proof.json), sniffed by first byte. Within this scope
 * `application/json` is parsed AS A BUFFER so a naturally uploaded proof.json is
 * byte-sniffed rather than parsed into an object.
 */
export function registerVerifyRoutes(app: FastifyInstance): void {
  app.register(async (scope) => {
    // Wipe inherited parsers in THIS scope only, then install buffer parsers.
    // (Encapsulated — the root's application/json parser is untouched.)
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      ["application/json", "application/zip", "application/octet-stream"],
      { parseAs: "buffer", bodyLimit: BODY_LIMIT_BYTES },
      bufferParser,
    );
    // multipart uses fastify-plugin (skip-override), so its multipart/form-data
    // parser lands in THIS scope alongside the buffer parsers above.
    await scope.register(multipart, { limits: { files: 2, fileSize: FILE_SIZE_BYTES } });

    scope.post("/api/verify", { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      if (request.isMultipart()) {
        let proofBytes: Buffer | undefined;
        let pdfBytes: Buffer | undefined;
        try {
          for await (const part of request.parts()) {
            if (part.type === "file") {
              const buf = await part.toBuffer();
              if (part.fieldname === "proof") proofBytes = buf;
              else if (part.fieldname === "pdf") pdfBytes = buf;
            }
          }
        } catch {
          return reply.code(400).send({ error: "file too large or malformed multipart body" });
        }
        if (!proofBytes) return reply.code(400).send({ error: "missing proof part" });
        return reply.code(200).send(await verifyProof(proofBytes, pdfBytes));
      }

      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        return reply.code(400).send({ error: "expected a proof.json or .zip body" });
      }
      const dispatched = await verifyBuffer(body);
      if (!dispatched.ok) {
        return reply.code(400).send({ error: "unrecognized body: expected a proof.json ({) or .zip (PK) payload" });
      }
      return reply.code(200).send(dispatched.result);
    });
  });
}
