import crypto from 'crypto';

// Standard DER OIDs
export const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
export const OID_RSA_SHA256 = '1.2.840.113549.1.1.11';
export const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
export const OID_ED25519 = '1.3.101.112';
export const OID_CMS_SIGNED_DATA = '1.2.840.113549.1.7.2';
export const OID_ID_CT_TSTINFO = '1.2.840.113549.1.9.16.1.4';
export const OID_ATTR_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
export const OID_EXT_KEY_USAGE = '2.5.29.37';
export const OID_ID_KP_TIMESTAMPING = '1.3.6.1.5.5.7.3.8';

export function derEncodeLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let v = len;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function derWrap(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derEncodeLength(content.length), content]);
}

export function derSequence(items: Buffer[]): Buffer {
  return derWrap(0x30, Buffer.concat(items));
}

export function derSet(items: Buffer[]): Buffer {
  return derWrap(0x31, Buffer.concat(items));
}

export function derOctetString(buf: Buffer): Buffer {
  return derWrap(0x04, buf);
}

export function derNull(): Buffer {
  return Buffer.from([0x05, 0x00]);
}

export function derBoolean(value: boolean): Buffer {
  return Buffer.from([0x01, 0x01, value ? 0xff : 0x00]);
}

export function derIntegerFromBuffer(unsignedBigEndian: Buffer): Buffer {
  let start = 0;
  while (start < unsignedBigEndian.length - 1 && unsignedBigEndian[start] === 0x00) {
    start += 1;
  }
  let slice = unsignedBigEndian.subarray(start);
  if (slice.length === 0) slice = Buffer.from([0]);
  if ((slice[0]! & 0x80) !== 0) {
    slice = Buffer.concat([Buffer.from([0x00]), slice]);
  }
  return derWrap(0x02, slice);
}

export function derIntegerNumber(n: number): Buffer {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(n, 0);
  return derIntegerFromBuffer(b);
}

export function derOid(oid: string): Buffer {
  const parts = oid.split('.').map((p) => Number(p));
  if (parts.length < 2) throw new Error(`Invalid OID: ${oid}`);
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i]!;
    if (val === 0) {
      out.push(0);
      continue;
    }
    const stack: number[] = [];
    while (val > 0) {
      stack.unshift((val & 0x7f) | (stack.length > 0 ? 0x80 : 0));
      val >>>= 7;
    }
    out.push(...stack);
  }
  return derWrap(0x06, Buffer.from(out));
}

export function derGeneralizedTime(date: Date): Buffer {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const s =
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`;
  return derWrap(0x18, Buffer.from(s, 'ascii'));
}

export interface DerNode {
  tag: number;
  start: number;
  end: number;
  contentStart: number;
  raw: Buffer;
  content: Buffer;
  children: DerNode[];
}

export function parseDerNode(buf: Buffer, offset = 0): DerNode {
  if (offset >= buf.length) throw new Error('Unexpected EOF reading DER node');
  const tag = buf[offset]!;
  let lenByteIdx = offset + 1;
  if (lenByteIdx >= buf.length) throw new Error('Truncated DER length');
  const lenByte = buf[lenByteIdx]!;
  lenByteIdx += 1;

  let contentLen = 0;
  if ((lenByte & 0x80) === 0) {
    contentLen = lenByte;
  } else {
    const octets = lenByte & 0x7f;
    if (octets === 0 || octets > 4 || lenByteIdx + octets > buf.length) {
      throw new Error('Unsupported or truncated DER length octets');
    }
    for (let i = 0; i < octets; i += 1) {
      contentLen = (contentLen << 8) | buf[lenByteIdx + i]!;
    }
    lenByteIdx += octets;
  }

  const end = lenByteIdx + contentLen;
  if (end > buf.length) throw new Error('DER node length exceeds buffer bounds');
  const content = buf.subarray(lenByteIdx, end);
  const raw = buf.subarray(offset, end);

  const isConstructed = (tag & 0x20) !== 0;
  const children: DerNode[] = [];
  if (isConstructed) {
    let cursor = 0;
    while (cursor < content.length) {
      const child = parseDerNode(content, cursor);
      children.push(child);
      cursor = child.end;
    }
  }

  return {
    tag,
    start: offset,
    end,
    contentStart: lenByteIdx,
    raw,
    content,
    children,
  };
}

export function decodeDerOid(content: Buffer): string {
  if (content.length === 0) return '';
  const first = content[0]!;
  const parts = [Math.floor(first / 40), first % 40];
  let acc = 0;
  for (let i = 1; i < content.length; i += 1) {
    const b = content[i]!;
    acc = (acc << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(acc);
      acc = 0;
    }
  }
  return parts.join('.');
}

function parseAsn1Time(node: DerNode): Date {
  const str = node.content.toString('ascii');
  if (node.tag === 0x18) {
    // GeneralizedTime YYYYMMDDHHMMSS(.sss)?Z
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d+))?Z$/.exec(str);
    if (!m) throw new Error(`Invalid DER GeneralizedTime: ${str}`);
    return new Date(
      Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6]),
      ),
    );
  }
  throw new Error(`Unsupported ASN.1 time tag 0x${node.tag.toString(16)}`);
}

/**
 * Builds an RFC 3161 DER-encoded TimeStampReq over SHA-256(root) with a random nonce.
 */
export function buildRfc3161TimeStampReq(params: {
  rootBytes: Buffer;
  nonceBytes: Buffer;
}): Buffer {
  if (params.rootBytes.length !== 32) {
    throw new Error('rootBytes must be 32 bytes (SHA-256 digest)');
  }
  const sha256AlgId = derSequence([derOid(OID_SHA256), derNull()]);
  const messageImprint = derSequence([sha256AlgId, derOctetString(params.rootBytes)]);
  return derSequence([
    derIntegerNumber(1),
    messageImprint,
    derOid('1.2.3.4'),
    derIntegerFromBuffer(params.nonceBytes),
    derBoolean(true),
  ]);
}

function normalizeUnsignedIntBuf(derIntContent: Buffer): Buffer {
  let start = 0;
  while (start < derIntContent.length - 1 && derIntContent[start] === 0x00) {
    start += 1;
  }
  return derIntContent.subarray(start);
}

function certHasTimeStampingEku(cert: crypto.X509Certificate): boolean {
  const der = cert.raw;
  const root = parseDerNode(der);
  const tbs = root.children[0];
  if (!tbs) return false;
  // Find explicit [3] extensions tag 0xA3
  const extWrapper = tbs.children.find((c) => c.tag === 0xa3);
  const extSeq = extWrapper?.children[0];
  if (!extSeq) return false;
  for (const ext of extSeq.children) {
    const oidNode = ext.children[0];
    if (!oidNode || decodeDerOid(oidNode.content) !== OID_EXT_KEY_USAGE) continue;
    const octNode = ext.children[ext.children.length - 1];
    if (!octNode || octNode.tag !== 0x04) continue;
    const ekuSeq = parseDerNode(octNode.content);
    for (const usageOidNode of ekuSeq.children) {
      if (decodeDerOid(usageOidNode.content) === OID_ID_KP_TIMESTAMPING) {
        return true;
      }
    }
  }
  return false;
}

export interface Rfc3161VerifyResult {
  valid: boolean;
  genTime?: Date;
  certSubject?: string;
  reason?: string;
}

/**
 * Strictly verifies an RFC 3161 TimeStampResp against:
 * 1) PKIStatus == granted (0 | 1)
 * 2) TSTInfo.messageImprint == expectedRootBytes
 * 3) TSTInfo.nonce == expectedNonceBytes
 * 4) CMS SignedData signature verifies using embedded TSA signing cert
 * 5) TSA cert includes id-kp-timeStamping EKU (1.3.6.1.5.5.7.3.8)
 * 6) TSA cert was valid specifically at TSTInfo.genTime (NOT DB createdAt)
 * 7) TSA cert chains cryptographically to one of trustedRootPems (valid at genTime)
 */
export function verifyRfc3161Token(params: {
  tokenBuffer: Buffer;
  expectedRootBytes: Buffer;
  expectedNonceBytes: Buffer;
  trustedRootPems: string[];
}): Rfc3161VerifyResult {
  try {
    const resp = parseDerNode(params.tokenBuffer);
    if (resp.tag !== 0x30 || resp.children.length < 2) {
      return { valid: false, reason: 'Invalid TimeStampResp structure' };
    }

    const statusInfo = resp.children[0]!;
    const statusInt = statusInfo.children[0]?.content[0] ?? 99;
    if (statusInt !== 0 && statusInt !== 1) {
      return { valid: false, reason: `TSA rejected timestamp request (PKIStatus=${statusInt})` };
    }

    const contentInfo = resp.children[1]!;
    const contentTypeOid = decodeDerOid(contentInfo.children[0]?.content ?? Buffer.alloc(0));
    if (contentTypeOid !== OID_CMS_SIGNED_DATA) {
      return { valid: false, reason: 'Timestamp token is not CMS SignedData' };
    }

    const signedData = contentInfo.children[1]?.children[0];
    if (!signedData || signedData.tag !== 0x30) {
      return { valid: false, reason: 'Malformed CMS SignedData' };
    }

    const encapContentInfo = signedData.children.find(
      (c) =>
        c.tag === 0x30 &&
        c.children[0]?.tag === 0x06 &&
        decodeDerOid(c.children[0].content) === OID_ID_CT_TSTINFO,
    );
    if (!encapContentInfo) {
      return { valid: false, reason: 'SignedData missing encapsulated TSTInfo' };
    }

    const tstInfoOctet = encapContentInfo.children[1]?.children[0];
    if (!tstInfoOctet || tstInfoOctet.tag !== 0x04) {
      return { valid: false, reason: 'Malformed TSTInfo octet string' };
    }

    const tstInfoRaw = tstInfoOctet.content;
    const tstInfo = parseDerNode(tstInfoRaw);
    if (tstInfo.tag !== 0x30 || tstInfo.children.length < 5) {
      return { valid: false, reason: 'Invalid TSTInfo SEQUENCE' };
    }

    // TSTInfo: version, policy, messageImprint, serialNumber, genTime, ... [, nonce]
    const messageImprint = tstInfo.children[2]!;
    const algOid = decodeDerOid(
      messageImprint.children[0]?.children[0]?.content ?? Buffer.alloc(0),
    );
    if (algOid !== OID_SHA256) {
      return { valid: false, reason: `Unsupported TSTInfo hash algorithm ${algOid}` };
    }
    const hashedMessage = messageImprint.children[1]?.content ?? Buffer.alloc(0);
    if (
      hashedMessage.length !== params.expectedRootBytes.length ||
      !crypto.timingSafeEqual(hashedMessage, params.expectedRootBytes)
    ) {
      return { valid: false, reason: 'TSA messageImprint does not match anchor Merkle root' };
    }

    const genTimeNode = tstInfo.children[4]!;
    const genTime = parseAsn1Time(genTimeNode);

    // Check nonce exact equality
    const integerChildren = tstInfo.children.filter((c) => c.tag === 0x02);
    // integerChildren: [0]=version, [1]=serialNumber, [2]=nonce (when present without optional tag collisions)
    const nonceNode = integerChildren[2];
    if (!nonceNode) {
      return { valid: false, reason: 'TSA response omitted nonce' };
    }
    const actualNonce = normalizeUnsignedIntBuf(nonceNode.content);
    const expectedNonce = normalizeUnsignedIntBuf(params.expectedNonceBytes);
    if (
      actualNonce.length !== expectedNonce.length ||
      !crypto.timingSafeEqual(actualNonce, expectedNonce)
    ) {
      return { valid: false, reason: 'TSA response nonce mismatch' };
    }

    // Extract embedded certificates ([0] implicit CertificateSet tag 0xA0)
    const certsWrapper = signedData.children.find((c) => c.tag === 0xa0);
    const certs: crypto.X509Certificate[] = [];
    if (certsWrapper) {
      for (const certNode of certsWrapper.children) {
        certs.push(new crypto.X509Certificate(certNode.raw));
      }
    }
    if (certs.length === 0) {
      return { valid: false, reason: 'TSA token contains no signing certificate' };
    }

    const signerInfosSet = signedData.children[signedData.children.length - 1];
    const signerInfo = signerInfosSet?.children[0];
    if (!signerInfo || signerInfo.tag !== 0x30) {
      return { valid: false, reason: 'Missing SignerInfo in TSA token' };
    }

    const sigBytesNode = [...signerInfo.children].reverse().find((c) => c.tag === 0x04);
    if (!sigBytesNode) {
      return { valid: false, reason: 'Missing CMS signature bytes' };
    }

    const sigAlgNode = signerInfo.children.find(
      (c) =>
        c.tag === 0x30 &&
        c.children[0]?.tag === 0x06 &&
        [OID_RSA_SHA256, OID_ECDSA_SHA256, OID_ED25519].includes(
          decodeDerOid(c.children[0].content),
        ),
    );
    const sigAlgOid = sigAlgNode ? decodeDerOid(sigAlgNode.children[0]!.content) : OID_ECDSA_SHA256;

    const signedAttrsNode = signerInfo.children.find((c) => c.tag === 0xa0);
    let dataToVerify = tstInfoRaw;
    if (signedAttrsNode) {
      // Verify messageDigest attribute equals SHA-256(tstInfoRaw)
      const tstDigest = crypto.createHash('sha256').update(tstInfoRaw).digest();
      const digestAttr = signedAttrsNode.children.find(
        (attr) =>
          decodeDerOid(attr.children[0]?.content ?? Buffer.alloc(0)) === OID_ATTR_MESSAGE_DIGEST,
      );
      const attrDigestBytes = digestAttr?.children[1]?.children[0]?.content;
      if (
        !attrDigestBytes ||
        attrDigestBytes.length !== tstDigest.length ||
        !crypto.timingSafeEqual(attrDigestBytes, tstDigest)
      ) {
        return { valid: false, reason: 'CMS signedAttrs messageDigest mismatch' };
      }
      dataToVerify = derWrap(0x31, signedAttrsNode.content);
    }

    const verifyAlg = sigAlgOid === OID_ED25519 ? null : 'sha256';
    const signerCert = certs.find((cert) => {
      try {
        return crypto.verify(verifyAlg, dataToVerify, cert.publicKey, sigBytesNode.content);
      } catch {
        return false;
      }
    });

    if (!signerCert) {
      return { valid: false, reason: 'TSA CMS signature verification failed against certificate' };
    }

    // Check id-kp-timeStamping EKU
    if (!certHasTimeStampingEku(signerCert)) {
      return {
        valid: false,
        reason: 'TSA signing certificate lacks required id-kp-timeStamping EKU (1.3.6.1.5.5.7.3.8)',
      };
    }

    // Check signer certificate validity strictly at genTime
    const certFrom = new Date(signerCert.validFrom);
    const certTo = new Date(signerCert.validTo);
    if (genTime.getTime() < certFrom.getTime() || genTime.getTime() > certTo.getTime()) {
      return {
        valid: false,
        genTime,
        reason: `TSA signing certificate expired or not yet valid at genTime (${genTime.toISOString()})`,
      };
    }

    // Verify trust root chain
    if (!params.trustedRootPems || params.trustedRootPems.length === 0) {
      return { valid: false, reason: 'No TSA trusted root certificates configured' };
    }

    const trustedMatch = params.trustedRootPems.some((pem) => {
      try {
        const rootCert = new crypto.X509Certificate(pem);
        const rootFrom = new Date(rootCert.validFrom);
        const rootTo = new Date(rootCert.validTo);
        if (genTime.getTime() < rootFrom.getTime() || genTime.getTime() > rootTo.getTime()) {
          return false;
        }
        if (rootCert.fingerprint256 === signerCert.fingerprint256) {
          return true;
        }
        return signerCert.checkIssued(rootCert) && signerCert.verify(rootCert.publicKey);
      } catch {
        return false;
      }
    });

    if (!trustedMatch) {
      return {
        valid: false,
        reason: 'TSA certificate does not chain to any configured trust root',
      };
    }

    return {
      valid: true,
      genTime,
      certSubject: signerCert.subject,
    };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : 'Failed to parse or verify RFC 3161 token',
    };
  }
}

export async function fetchRfc3161Timestamp(params: {
  tsaUrl: string;
  rootBytes: Buffer;
  nonceBytes: Buffer;
  timeoutMs?: number;
}): Promise<Buffer> {
  const reqDer = buildRfc3161TimeStampReq({
    rootBytes: params.rootBytes,
    nonceBytes: params.nonceBytes,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 8000);
  try {
    const resp = await fetch(params.tsaUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/timestamp-query',
      },
      body: new Uint8Array(reqDer),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`TSA HTTP error ${resp.status}`);
    }
    return Buffer.from(await resp.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}
