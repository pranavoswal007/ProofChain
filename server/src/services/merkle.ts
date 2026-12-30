import crypto from 'crypto';

export const ANCHOR_TREE_VERSION = 1;
export const ZERO_ANCHOR_ROOT = '0'.repeat(64);

export interface AnchorLeafInput {
  chainId: string;
  seq: number;
  headHash: string;
}

export interface MerkleProofStep {
  position: 'left' | 'right';
  hash: string;
}

export interface AnchorLeafBuilt extends AnchorLeafInput {
  leafHash: string;
  proof: MerkleProofStep[];
}

export interface AnchorMerkleTreeResult {
  treeVersion: number;
  root: string;
  leafCount: number;
  leaves: AnchorLeafBuilt[];
}

function sha256Buf(buf: Buffer): Buffer {
  return crypto.createHash('sha256').update(buf).digest();
}

/**
 * Encodes exact domain-separated leaf preimage:
 * 0x00 || uint8(treeVersion) || uint16BE(chainIdBytes.length) || chainIdBytes || uint64BE(seq) || headHash(32 raw bytes)
 */
export function encodeAnchorLeafPreimage(params: {
  treeVersion?: number;
  chainId: string;
  seq: number;
  headHash: string;
}): Buffer {
  const version = params.treeVersion ?? ANCHOR_TREE_VERSION;
  if (!Number.isInteger(version) || version < 1 || version > 255) {
    throw new Error('treeVersion must fit in uint8 [1..255]');
  }
  if (!Number.isInteger(params.seq) || params.seq < 0) {
    throw new Error('seq must be a non-negative integer');
  }
  if (!/^[a-f0-9]{64}$/i.test(params.headHash)) {
    throw new Error('headHash must be a 32-byte (64-hex) SHA-256 digest');
  }

  const chainBytes = Buffer.from(params.chainId, 'utf8');
  if (chainBytes.length > 0xffff) {
    throw new Error('chainId exceeds uint16 length limit');
  }

  const out = Buffer.allocUnsafe(1 + 1 + 2 + chainBytes.length + 8 + 32);
  let offset = 0;
  out.writeUInt8(0x00, offset);
  offset += 1;
  out.writeUInt8(version, offset);
  offset += 1;
  out.writeUInt16BE(chainBytes.length, offset);
  offset += 2;
  chainBytes.copy(out, offset);
  offset += chainBytes.length;
  out.writeBigUInt64BE(BigInt(params.seq), offset);
  offset += 8;
  Buffer.from(params.headHash.toLowerCase(), 'hex').copy(out, offset);

  return out;
}

export function computeAnchorLeafHash(params: {
  treeVersion?: number;
  chainId: string;
  seq: number;
  headHash: string;
}): string {
  return sha256Buf(encodeAnchorLeafPreimage(params)).toString('hex');
}

export function hashMerkleInternalNode(leftHex: string, rightHex: string): string {
  const preimage = Buffer.allocUnsafe(1 + 32 + 32);
  preimage.writeUInt8(0x01, 0);
  Buffer.from(leftHex.toLowerCase(), 'hex').copy(preimage, 1);
  Buffer.from(rightHex.toLowerCase(), 'hex').copy(preimage, 33);
  return sha256Buf(preimage).toString('hex');
}

/**
 * Builds a deterministic domain-separated binary Merkle tree from the sorted SET of leaves
 * (deduplicated by chainId, sorted ascending by raw chainId bytes; odd nodes promoted unchanged).
 */
export function buildAnchorMerkleTree(
  rawInputs: AnchorLeafInput[],
  treeVersion = ANCHOR_TREE_VERSION,
): AnchorMerkleTreeResult {
  if (!rawInputs.length) {
    throw new Error('Cannot build Merkle tree from empty leaf set');
  }

  // Deduplicate into a canonical set keyed by chainId bytes
  const deduped = new Map<string, AnchorLeafInput>();
  for (const entry of rawInputs) {
    const existing = deduped.get(entry.chainId);
    if (!existing) {
      deduped.set(entry.chainId, entry);
    } else if (
      existing.seq !== entry.seq ||
      existing.headHash.toLowerCase() !== entry.headHash.toLowerCase()
    ) {
      throw new Error(`Conflicting leaf entries detected for chainId ${entry.chainId}`);
    }
  }

  const sorted = [...deduped.values()].sort((a, b) =>
    Buffer.compare(Buffer.from(a.chainId, 'utf8'), Buffer.from(b.chainId, 'utf8')),
  );

  const builtLeaves = sorted.map((item) => ({
    ...item,
    headHash: item.headHash.toLowerCase(),
    leafHash: computeAnchorLeafHash({ ...item, treeVersion }),
  }));

  // Build bottom-up tree layers storing hashes cleanly to derive per-leaf inclusion proofs
  const levels: string[][] = [builtLeaves.map((l) => l.leafHash)];
  while (levels[levels.length - 1]!.length > 1) {
    const curr = levels[levels.length - 1]!;
    const next: string[] = [];
    for (let i = 0; i < curr.length; i += 2) {
      if (i + 1 < curr.length) {
        next.push(hashMerkleInternalNode(curr[i]!, curr[i + 1]!));
      } else {
        // Odd node promoted unchanged (no self-duplication)
        next.push(curr[i]!);
      }
    }
    levels.push(next);
  }

  const root = levels[levels.length - 1]![0]!;
  const leavesWithProofs: AnchorLeafBuilt[] = builtLeaves.map((leaf, initialIdx) => {
    const proof: MerkleProofStep[] = [];
    let idx = initialIdx;
    for (let lvl = 0; lvl < levels.length - 1; lvl += 1) {
      const nodes = levels[lvl]!;
      const isRight = idx % 2 === 1;
      const siblingIdx = isRight ? idx - 1 : idx + 1;
      if (siblingIdx < nodes.length) {
        proof.push({
          position: isRight ? 'left' : 'right',
          hash: nodes[siblingIdx]!,
        });
      }
      idx = Math.floor(idx / 2);
    }
    return {
      ...leaf,
      proof,
    };
  });

  return {
    treeVersion,
    root,
    leafCount: leavesWithProofs.length,
    leaves: leavesWithProofs,
  };
}

export function verifyMerkleInclusionProof(params: {
  treeVersion?: number;
  chainId: string;
  seq: number;
  headHash: string;
  proof: MerkleProofStep[];
  expectedRoot: string;
}): boolean {
  try {
    let acc = computeAnchorLeafHash({
      treeVersion: params.treeVersion ?? ANCHOR_TREE_VERSION,
      chainId: params.chainId,
      seq: params.seq,
      headHash: params.headHash,
    });
    for (const step of params.proof) {
      if (!/^[a-f0-9]{64}$/i.test(step.hash)) return false;
      acc =
        step.position === 'left'
          ? hashMerkleInternalNode(step.hash, acc)
          : hashMerkleInternalNode(acc, step.hash);
    }
    return (
      acc.length === 64 &&
      /^[a-f0-9]{64}$/i.test(params.expectedRoot) &&
      crypto.timingSafeEqual(
        Buffer.from(acc, 'hex'),
        Buffer.from(params.expectedRoot.toLowerCase(), 'hex'),
      )
    );
  } catch {
    return false;
  }
}

/**
 * Exact Ed25519 signed payload preimage:
 * root(32) || uint32BE(leafCount) || uint64BE(epoch) || prevAnchorRoot(32) || uint16BE(keyIdLen) || keyIdBytes || uint8(treeVersion)
 */
export function serializeAnchorSignedPayload(params: {
  root: string;
  leafCount: number;
  epoch: number;
  prevAnchorRoot: string;
  keyId: string;
  treeVersion?: number;
}): Buffer {
  const treeVersion = params.treeVersion ?? ANCHOR_TREE_VERSION;
  if (!/^[a-f0-9]{64}$/i.test(params.root)) {
    throw new Error('root must be a 32-byte hex digest');
  }
  if (!/^[a-f0-9]{64}$/i.test(params.prevAnchorRoot)) {
    throw new Error('prevAnchorRoot must be a 32-byte hex digest');
  }
  if (!Number.isInteger(params.leafCount) || params.leafCount < 1) {
    throw new Error('leafCount must be a positive integer');
  }
  if (!Number.isInteger(params.epoch) || params.epoch < 0) {
    throw new Error('epoch must be a non-negative integer');
  }
  const keyIdBytes = Buffer.from(params.keyId, 'utf8');
  if (keyIdBytes.length === 0 || keyIdBytes.length > 0xffff) {
    throw new Error('keyId must fit in non-empty uint16');
  }

  const buf = Buffer.allocUnsafe(32 + 4 + 8 + 32 + 2 + keyIdBytes.length + 1);
  let offset = 0;
  Buffer.from(params.root.toLowerCase(), 'hex').copy(buf, offset);
  offset += 32;
  buf.writeUInt32BE(params.leafCount, offset);
  offset += 4;
  buf.writeBigUInt64BE(BigInt(params.epoch), offset);
  offset += 8;
  Buffer.from(params.prevAnchorRoot.toLowerCase(), 'hex').copy(buf, offset);
  offset += 32;
  buf.writeUInt16BE(keyIdBytes.length, offset);
  offset += 2;
  keyIdBytes.copy(buf, offset);
  offset += keyIdBytes.length;
  buf.writeUInt8(treeVersion, offset);

  return buf;
}

export function signAnchorPayloadEd25519(payloadBytes: Buffer, privateKeyPem: string): string {
  const key = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, payloadBytes, key).toString('base64');
}

export function verifyAnchorSignatureEd25519(
  payloadBytes: Buffer,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    return crypto.verify(null, payloadBytes, key, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}
