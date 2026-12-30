import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {
  serializeAnchorSignedPayload,
  verifyAnchorSignatureEd25519,
  verifyMerkleInclusionProof,
  type MerkleProofStep,
} from '../services/merkle';
import { verifyRfc3161Token } from '../services/rfc3161';

export interface StandaloneManifestFile {
  evidenceId?: string;
  filename: string;
  sha256: string;
  type?: string;
  status?: 'present' | 'erased';
}

export interface ExplicitAnchorKeyInput {
  keyId?: string;
  publicKeyPem: string;
  compromisedFrom?: string | null;
}

export interface StandalonePackManifest {
  packId: string;
  variant: string;
  generatedAt: string;
  attestedValidAtSeq: number;
  attestedHeadHash: string;
  integrityValid?: boolean;
  files: StandaloneManifestFile[];
  trustedRootPems?: string[];
  anchorAttestation?: {
    status?: 'anchored' | 'unanchored';
    anchorHead?: { epoch: number; root: string } | null;
    batch: {
      id: string;
      epoch: number;
      treeVersion: number;
      root: string;
      prevAnchorRoot: string;
      leafCount: number;
      signature: string;
      keyId: string;
      provider: 'rfc3161' | 'local_file';
      providerReceipt: {
        genTime?: string;
        nonceHex?: string;
        tsaTokenBase64?: string;
        localLogEntryHash?: string;
      };
      status?: string;
    } | null;
    leaf: {
      chainId: string;
      seq: number;
      headHash: string;
      leafHash: string;
      proof: MerkleProofStep[];
    } | null;
    keys?: Array<{
      keyId: string;
      publicKeyPem: string;
      status: string;
      compromisedFrom?: string | null;
    }>;
  } | null;
}

export interface VerifyPackOfflineResult {
  status: 'verified' | 'unanchored' | 'failed';
  valid: boolean;
  packId: string;
  filesVerified: number;
  erasedFilesSkipped: number;
  merkleValid: boolean;
  signatureValid: boolean;
  timestampValid: boolean;
  genTime: string | null;
  warnings: string[];
  errors: string[];
}

export interface VerifyPackOfflineOptions {
  /** Explicit TSA root CA PEM certificates supplied offline (never fetched from server) */
  trustedRootPems?: string[];
  /** Explicit Ed25519 public key(s) supplied offline via --key / --key-bundle (never fetched from server) */
  anchorPublicKeys?: ExplicitAnchorKeyInput[];
}

/**
 * Minimal zero-dependency ZIP reader using End-of-Central-Directory (supports stored=0 & deflate=8).
 */
export function extractZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP file: EOCD signature not found');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory entry');
    }
    const compression = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid local file header for ${name}`);
    }
    const lNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const rawData = zipBuf.subarray(dataStart, dataStart + compressedSize);

    if (compression === 0) {
      entries.set(name, rawData);
    } else if (compression === 8) {
      entries.set(name, zlib.inflateRawSync(rawData));
    } else {
      throw new Error(`Unsupported ZIP compression method ${compression} for ${name}`);
    }
  }
  return entries;
}

/**
 * Secret-free third-party Evidence Pack verifier (never contacts ProofChain servers).
 * Verifies file SHA-256 digests, Merkle inclusion proof, Ed25519 signature using pinned/supplied public keys,
 * and RFC 3161 TSA receipt against supplied trust roots.
 * Returns status='unanchored' (valid=true, exit 0 with warning) when a pack has no anchor batch yet.
 */
export function verifyPackOffline(
  inputPath: string,
  options: VerifyPackOfflineOptions = {},
): VerifyPackOfflineResult {
  const absPath = path.resolve(inputPath);
  if (!fs.existsSync(absPath)) {
    return {
      status: 'failed',
      valid: false,
      packId: '',
      filesVerified: 0,
      erasedFilesSkipped: 0,
      merkleValid: false,
      signatureValid: false,
      timestampValid: false,
      genTime: null,
      warnings: [],
      errors: [`File not found: ${absPath}`],
    };
  }

  let manifest: StandalonePackManifest;
  const zipEntries = absPath.toLowerCase().endsWith('.zip')
    ? extractZipEntries(fs.readFileSync(absPath))
    : null;

  if (zipEntries) {
    const manifestBuf = zipEntries.get('manifest.json');
    if (!manifestBuf) {
      return {
        status: 'failed',
        valid: false,
        packId: '',
        filesVerified: 0,
        erasedFilesSkipped: 0,
        merkleValid: false,
        signatureValid: false,
        timestampValid: false,
        genTime: null,
        warnings: [],
        errors: ['ZIP archive does not contain manifest.json'],
      };
    }
    manifest = JSON.parse(manifestBuf.toString('utf8')) as StandalonePackManifest;
  } else {
    manifest = JSON.parse(fs.readFileSync(absPath, 'utf8')) as StandalonePackManifest;
  }

  const baseDir = path.dirname(absPath);
  const errors: string[] = [];
  const warnings: string[] = [];
  let filesVerified = 0;
  let erasedFilesSkipped = 0;

  for (const entry of manifest.files ?? []) {
    if (entry.status === 'erased') {
      erasedFilesSkipped += 1;
      continue;
    }

    let fileBuf: Buffer | null = null;
    if (zipEntries) {
      fileBuf = zipEntries.get(entry.filename) ?? zipEntries.get(`files/${entry.filename}`) ?? null;
    } else {
      const candidates = [
        path.join(baseDir, entry.filename),
        path.join(baseDir, 'files', entry.filename),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          fileBuf = fs.readFileSync(candidate);
          break;
        }
      }
    }

    if (!fileBuf) {
      errors.push(`Missing evidence file for manifest entry "${entry.filename}"`);
      continue;
    }
    const actualSha = crypto.createHash('sha256').update(fileBuf).digest('hex');
    if (actualSha !== entry.sha256.toLowerCase()) {
      errors.push(
        `File SHA-256 mismatch for "${entry.filename}": expected ${entry.sha256}, got ${actualSha}`,
      );
    } else {
      filesVerified += 1;
    }
  }

  const att = manifest.anchorAttestation;
  if (!att || !att.batch || !att.leaf) {
    warnings.push(
      'Pack is unanchored: no confirmed external anchor batch covered this PO at generation/refresh time; file digests verified.',
    );
    const okUnanchored = errors.length === 0;
    return {
      status: okUnanchored ? 'unanchored' : 'failed',
      valid: okUnanchored,
      packId: manifest.packId ?? '',
      filesVerified,
      erasedFilesSkipped,
      merkleValid: false,
      signatureValid: false,
      timestampValid: false,
      genTime: null,
      warnings,
      errors,
    };
  }

  const { batch, leaf, keys: manifestKeys } = att;
  const merkleValid = verifyMerkleInclusionProof({
    treeVersion: batch.treeVersion,
    chainId: leaf.chainId,
    seq: leaf.seq,
    headHash: leaf.headHash,
    proof: leaf.proof,
    expectedRoot: batch.root,
  });
  if (!merkleValid) {
    errors.push('Merkle inclusion proof failed verification against anchor root');
  }

  let signatureValid = false;
  let matchedKey: ExplicitAnchorKeyInput | undefined;

  const explicitKeys = options.anchorPublicKeys;
  const candidateKeys: ExplicitAnchorKeyInput[] =
    explicitKeys && explicitKeys.length > 0 ? explicitKeys : (manifestKeys ?? []);

  if (candidateKeys.length === 0) {
    errors.push(
      'No Ed25519 public key supplied (--key / --key-bundle) or embedded in offline bundle',
    );
  } else {
    const signedPayload = serializeAnchorSignedPayload({
      root: batch.root,
      leafCount: batch.leafCount,
      epoch: batch.epoch,
      prevAnchorRoot: batch.prevAnchorRoot,
      keyId: batch.keyId,
      treeVersion: batch.treeVersion,
    });

    // If explicit keys are supplied without keyId constraint, test each supplied PEM against signature
    const keyFiltered = candidateKeys.filter((k) => !k.keyId || k.keyId === batch.keyId);
    const keysToTry = keyFiltered.length > 0 ? keyFiltered : candidateKeys;

    for (const candidate of keysToTry) {
      if (verifyAnchorSignatureEd25519(signedPayload, batch.signature, candidate.publicKeyPem)) {
        signatureValid = true;
        matchedKey = candidate;
        break;
      }
    }
    if (!signatureValid) {
      errors.push(
        explicitKeys && explicitKeys.length > 0
          ? `Supplied Ed25519 public key(s) do not verify anchor signature for keyId "${batch.keyId}"`
          : `Ed25519 anchor root signature verification failed for keyId "${batch.keyId}"`,
      );
    }
  }

  let timestampValid = false;
  const genTime = batch.providerReceipt?.genTime ?? null;
  if (batch.provider === 'local_file') {
    timestampValid = Boolean(genTime && batch.providerReceipt?.localLogEntryHash);
    if (!timestampValid) {
      errors.push('Missing local anchor log receipt');
    }
  } else {
    if (!batch.providerReceipt?.tsaTokenBase64 || !batch.providerReceipt?.nonceHex) {
      errors.push('Missing RFC 3161 TSA token or nonce in anchor receipt');
    } else {
      const trustedRoots =
        options.trustedRootPems && options.trustedRootPems.length > 0
          ? options.trustedRootPems
          : (manifest.trustedRootPems ??
            (process.env.TSA_TRUST_ROOTS_PEM ? [process.env.TSA_TRUST_ROOTS_PEM] : []));
      const tsaRes = verifyRfc3161Token({
        tokenBuffer: Buffer.from(batch.providerReceipt.tsaTokenBase64, 'base64'),
        expectedRootBytes: Buffer.from(batch.root, 'hex'),
        expectedNonceBytes: Buffer.from(batch.providerReceipt.nonceHex, 'hex'),
        trustedRootPems: trustedRoots,
      });
      timestampValid = tsaRes.valid;
      if (!tsaRes.valid) {
        errors.push(`RFC 3161 verification failed: ${tsaRes.reason ?? 'invalid token'}`);
      }
    }
  }

  if (matchedKey?.compromisedFrom && genTime) {
    if (new Date(genTime).getTime() >= new Date(matchedKey.compromisedFrom).getTime()) {
      signatureValid = false;
      errors.push('signed after key compromise');
    }
  }

  const valid = errors.length === 0 && merkleValid && signatureValid && timestampValid;

  return {
    status: valid ? 'verified' : 'failed',
    valid,
    packId: manifest.packId ?? '',
    filesVerified,
    erasedFilesSkipped,
    merkleValid,
    signatureValid,
    timestampValid,
    genTime,
    warnings,
    errors,
  };
}

function readPemOrLiteral(val: string): string {
  if (val.includes('BEGIN ')) return val;
  return fs.readFileSync(path.resolve(val), 'utf8');
}

function parseCliArgs(argv: string[]): {
  target?: string;
  options: VerifyPackOfflineOptions;
} {
  const anchorPublicKeys: ExplicitAnchorKeyInput[] = [];
  const trustedRootPems: string[] = [];
  let target: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--key' && argv[i + 1]) {
      anchorPublicKeys.push({ publicKeyPem: readPemOrLiteral(argv[i + 1]!) });
      i += 1;
    } else if (arg === '--key-bundle' && argv[i + 1]) {
      const raw = JSON.parse(fs.readFileSync(path.resolve(argv[i + 1]!), 'utf8')) as {
        keys?: ExplicitAnchorKeyInput[];
      };
      for (const k of raw.keys ?? []) {
        anchorPublicKeys.push(k);
      }
      i += 1;
    } else if (arg === '--trust-root' && argv[i + 1]) {
      trustedRootPems.push(readPemOrLiteral(argv[i + 1]!));
      i += 1;
    } else if (!arg.startsWith('--') && !target) {
      target = arg;
    }
  }

  return {
    target,
    options: {
      ...(anchorPublicKeys.length > 0 ? { anchorPublicKeys } : {}),
      ...(trustedRootPems.length > 0 ? { trustedRootPems } : {}),
    },
  };
}

if (require.main === module) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.target) {
    console.error(
      'Usage: npm run verify:pack -- <pack.zip|manifest.json> [--key <pubkey.pem>] [--key-bundle <keys.json>] [--trust-root <ca.pem>]',
    );
    process.exit(2);
  }
  const result = verifyPackOffline(parsed.target, parsed.options);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.valid ? 0 : 1);
}
