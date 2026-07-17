import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Db } from "../db.js";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  tag: string;
}

export function getOrCreateKek(db: Db): Buffer {
  const row = db.prepare("SELECT value FROM app_meta WHERE key='provider_key_kek'").get() as
    | { value: string }
    | undefined;
  if (row) return Buffer.from(row.value, "hex");
  const kek = randomBytes(32);
  db.prepare("INSERT INTO app_meta (key, value) VALUES ('provider_key_kek', ?)").run(
    kek.toString("hex")
  );
  return kek;
}

export function encryptSecret(plain: string, kek: Buffer): EncryptedSecret {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, kek, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
  };
}

export function decryptSecret(enc: EncryptedSecret, kek: Buffer): string {
  const iv = Buffer.from(enc.iv, "base64");
  const tag = Buffer.from(enc.tag, "base64");
  const ciphertext = Buffer.from(enc.ciphertext, "base64");
  const decipher = createDecipheriv(ALGORITHM, kek, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}
