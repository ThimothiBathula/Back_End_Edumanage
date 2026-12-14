const crypto = require("crypto");
const fs = require("fs");
const { parseEncryptionKey } = require("./config");

const MAGIC_HEADER = Buffer.from("EDUBKP01", "ascii"); // 8 bytes
const IV_LENGTH = 12; // NIST SP 800-38D standard GCM IV length
const AUTH_TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC_HEADER.length + IV_LENGTH; // 20 bytes
const MIN_ENCRYPTED_SIZE = HEADER_LENGTH + AUTH_TAG_LENGTH;
const PG_CUSTOM_DUMP_MAGIC = Buffer.from("PGDMP", "ascii");

function generateEncryptionKey() {
  return crypto.randomBytes(32).toString("hex");
}

function computeFileChecksums(filePath) {
  return new Promise((resolve, reject) => {
    const md5Hash = crypto.createHash("md5");
    const sha256Hash = crypto.createHash("sha256");
    let size = 0;

    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => {
      size += chunk.length;
      md5Hash.update(chunk);
      sha256Hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      resolve({
        size,
        md5: md5Hash.digest("hex"),
        sha256: sha256Hash.digest("hex"),
      });
    });
  });
}

/**
 * Encrypts a file using AES-256-GCM with AAD binding on header + IV.
 * File layout: [8B MAGIC 'EDUBKP01'][12B IV][ciphertext...][16B GCM AuthTag]
 */
function encryptFile(inputPath, outputPath, rawEncryptionKey) {
  const key = parseEncryptionKey(rawEncryptionKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const aad = Buffer.concat([MAGIC_HEADER, iv]);

  return new Promise((resolve, reject) => {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);

    const readStream = fs.createReadStream(inputPath);
    const writeStream = fs.createWriteStream(outputPath, { mode: 0o600 });

    let inputBytes = 0;
    let outputBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      readStream.destroy();
      writeStream.destroy();
      reject(err);
    };

    writeStream.write(MAGIC_HEADER);
    writeStream.write(iv);
    outputBytes += HEADER_LENGTH;

    readStream.on("error", fail);
    writeStream.on("error", fail);

    readStream.on("data", (chunk) => {
      inputBytes += chunk.length;
      const encrypted = cipher.update(chunk);
      if (encrypted.length > 0) {
        outputBytes += encrypted.length;
        if (!writeStream.write(encrypted)) {
          readStream.pause();
          writeStream.once("drain", () => readStream.resume());
        }
      }
    });

    readStream.on("end", () => {
      try {
        const finalChunk = cipher.final();
        if (finalChunk.length > 0) {
          outputBytes += finalChunk.length;
          writeStream.write(finalChunk);
        }
        const authTag = cipher.getAuthTag();
        writeStream.write(authTag);
        outputBytes += authTag.length;
        writeStream.end(() => {
          if (settled) return;
          settled = true;
          resolve({
            inputBytes,
            outputBytes,
            algorithm: "aes-256-gcm",
          });
        });
      } catch (err) {
        fail(err);
      }
    });
  });
}

function readHeaderAndTag(encPath) {
  const stat = fs.statSync(encPath);
  if (stat.size < MIN_ENCRYPTED_SIZE) {
    throw new Error("Encrypted backup file is truncated or corrupt (below minimum envelope size).");
  }

  const fd = fs.openSync(encPath, "r");
  try {
    const headerBuf = Buffer.alloc(HEADER_LENGTH);
    fs.readSync(fd, headerBuf, 0, HEADER_LENGTH, 0);

    const magic = headerBuf.subarray(0, MAGIC_HEADER.length);
    if (!magic.equals(MAGIC_HEADER)) {
      throw new Error("Invalid encrypted backup header magic.");
    }

    const iv = headerBuf.subarray(MAGIC_HEADER.length, HEADER_LENGTH);
    const authTag = Buffer.alloc(AUTH_TAG_LENGTH);
    fs.readSync(fd, authTag, 0, AUTH_TAG_LENGTH, stat.size - AUTH_TAG_LENGTH);

    return {
      fileSize: stat.size,
      iv,
      authTag,
      aad: Buffer.concat([MAGIC_HEADER, iv]),
      ciphertextEnd: stat.size - AUTH_TAG_LENGTH - 1,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Decrypts an AES-256-GCM backup file and validates authentication tag.
 */
function decryptFile(encPath, outputPath, rawEncryptionKey) {
  const key = parseEncryptionKey(rawEncryptionKey);
  const { fileSize, iv, authTag, aad, ciphertextEnd } = readHeaderAndTag(encPath);

  return new Promise((resolve, reject) => {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    const writeStream = fs.createWriteStream(outputPath, { mode: 0o600 });
    let decryptedBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      writeStream.destroy();
      try {
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      } catch {
        // ignore partial plaintext cleanup errors
      }
      reject(err);
    };

    writeStream.on("error", fail);

    const finishDecryption = () => {
      try {
        const finalChunk = decipher.final();
        if (finalChunk.length > 0) {
          decryptedBytes += finalChunk.length;
          writeStream.write(finalChunk);
        }
        writeStream.end(() => {
          if (settled) return;
          settled = true;
          resolve({ decryptedBytes });
        });
      } catch (err) {
        fail(new Error(`Backup decryption authentication failed: ${err.message}`));
      }
    };

    if (fileSize === MIN_ENCRYPTED_SIZE) {
      finishDecryption();
      return;
    }

    const readStream = fs.createReadStream(encPath, {
      start: HEADER_LENGTH,
      end: ciphertextEnd,
    });
    readStream.on("error", fail);
    readStream.on("data", (chunk) => {
      const plain = decipher.update(chunk);
      if (plain.length > 0) {
        decryptedBytes += plain.length;
        if (!writeStream.write(plain)) {
          readStream.pause();
          writeStream.once("drain", () => readStream.resume());
        }
      }
    });
    readStream.on("end", finishDecryption);
  });
}

/**
 * Streams through AES-256-GCM verification in memory (no plaintext written to disk)
 * to confirm valid auth tag, wrong-key/corruption resistance, and optional PGDMP header.
 */
function verifyEncryptedBackup(encPath, rawEncryptionKey, options = {}) {
  const { expectPgDumpHeader = true } = options;
  const key = parseEncryptionKey(rawEncryptionKey);
  const { fileSize, iv, authTag, aad, ciphertextEnd } = readHeaderAndTag(encPath);

  return new Promise((resolve, reject) => {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    let firstBytes = Buffer.alloc(0);
    let decryptedBytes = 0;

    const finishVerify = () => {
      try {
        const finalChunk = decipher.final();
        if (finalChunk.length > 0) {
          decryptedBytes += finalChunk.length;
          if (firstBytes.length < PG_CUSTOM_DUMP_MAGIC.length) {
            firstBytes = Buffer.concat([firstBytes, finalChunk]).subarray(0, PG_CUSTOM_DUMP_MAGIC.length);
          }
        }
        if (expectPgDumpHeader && !firstBytes.equals(PG_CUSTOM_DUMP_MAGIC)) {
          reject(new Error("Decrypted payload missing valid PostgreSQL custom dump (PGDMP) header."));
          return;
        }
        resolve({ verified: true, decryptedBytes, encryptedBytes: fileSize });
      } catch (err) {
        reject(new Error(`Encrypted backup integrity check failed: ${err.message}`));
      }
    };

    if (fileSize === MIN_ENCRYPTED_SIZE) {
      finishVerify();
      return;
    }

    const readStream = fs.createReadStream(encPath, {
      start: HEADER_LENGTH,
      end: ciphertextEnd,
    });
    readStream.on("error", reject);
    readStream.on("data", (chunk) => {
      const plain = decipher.update(chunk);
      decryptedBytes += plain.length;
      if (firstBytes.length < PG_CUSTOM_DUMP_MAGIC.length && plain.length > 0) {
        firstBytes = Buffer.concat([firstBytes, plain]).subarray(0, PG_CUSTOM_DUMP_MAGIC.length);
      }
    });
    readStream.on("end", finishVerify);
  });
}

module.exports = {
  MAGIC_HEADER,
  PG_CUSTOM_DUMP_MAGIC,
  generateEncryptionKey,
  computeFileChecksums,
  encryptFile,
  decryptFile,
  verifyEncryptedBackup,
};
