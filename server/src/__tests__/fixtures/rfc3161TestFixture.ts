import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  derBoolean,
  derGeneralizedTime,
  derIntegerFromBuffer,
  derIntegerNumber,
  derNull,
  derOctetString,
  derOid,
  derSequence,
  derSet,
  derWrap,
  OID_CMS_SIGNED_DATA,
  OID_ECDSA_SHA256,
  OID_ID_CT_TSTINFO,
  OID_SHA256,
} from '../../services/rfc3161';

export interface TsaTestAuthority {
  tmpDir: string;
  rootCaCertPem: string;
  rootCaKey: crypto.KeyObject;
  validTsaCertPem: string;
  validTsaKey: crypto.KeyObject;
  expiredTsaCertPem: string;
  expiredTsaKey: crypto.KeyObject;
  wrongEkuTsaCertPem: string;
  wrongEkuTsaKey: crypto.KeyObject;
  untrustedTsaCertPem: string;
  untrustedTsaKey: crypto.KeyObject;
  cleanup: () => void;
}

function runOpenssl(args: string[], cwd: string) {
  execFileSync('openssl', args, { cwd, stdio: 'pipe' });
}

function signCertWithOpenssl(params: {
  dir: string;
  prefix: string;
  caCertPath: string;
  caKeyPath: string;
  cn: string;
  extConfig: string;
  startDate: string; // YYMMDDHHMMSSZ
  endDate: string; // YYMMDDHHMMSSZ
}): { certPem: string; key: crypto.KeyObject; certPath: string; keyPath: string } {
  const keyPath = path.join(params.dir, `${params.prefix}.key.pem`);
  const csrPath = path.join(params.dir, `${params.prefix}.csr.pem`);
  const certPath = path.join(params.dir, `${params.prefix}.cert.pem`);
  const extPath = path.join(params.dir, `${params.prefix}.ext`);

  runOpenssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', keyPath], params.dir);
  runOpenssl(
    ['req', '-new', '-key', keyPath, '-subj', `/CN=${params.cn}`, '-out', csrPath],
    params.dir,
  );
  fs.writeFileSync(extPath, params.extConfig, 'utf8');

  // Use a mini CA directory with openssl ca (or fakefaketime? No, openssl x509 / ca supports -startdate/-enddate!)
  const indexFile = path.join(params.dir, `${params.prefix}_index.txt`);
  const serialFile = path.join(params.dir, `${params.prefix}_serial`);
  fs.writeFileSync(indexFile, '', 'utf8');
  fs.writeFileSync(serialFile, '1001\n', 'utf8');

  const caConfPath = path.join(params.dir, `${params.prefix}_ca.cnf`);
  fs.writeFileSync(
    caConfPath,
    `[ ca ]
default_ca = CA_default

[ CA_default ]
dir = ${params.dir}
database = ${indexFile}
serial = ${serialFile}
new_certs_dir = ${params.dir}
certificate = ${params.caCertPath}
private_key = ${params.caKeyPath}
default_md = sha256
policy = policy_anything
x509_extensions = v3_ext
copy_extensions = none

[ policy_anything ]
commonName = supplied

[ v3_ext ]
${params.extConfig}
`,
    'utf8',
  );

  runOpenssl(
    [
      'ca',
      '-batch',
      '-config',
      caConfPath,
      '-in',
      csrPath,
      '-out',
      certPath,
      '-startdate',
      params.startDate,
      '-enddate',
      params.endDate,
      '-notext',
    ],
    params.dir,
  );

  const certPem = fs.readFileSync(certPath, 'utf8');
  const key = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
  return { certPem, key, certPath, keyPath };
}

export function createMockTsaAuthority(): TsaTestAuthority {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofchain-tsa-test-'));

  const createRoot = (prefix: string, cn: string) => {
    const keyPath = path.join(tmpDir, `${prefix}.key.pem`);
    const csrPath = path.join(tmpDir, `${prefix}.csr.pem`);
    const certPath = path.join(tmpDir, `${prefix}.cert.pem`);
    const indexFile = path.join(tmpDir, `${prefix}_index.txt`);
    const serialFile = path.join(tmpDir, `${prefix}_serial`);
    const cnfPath = path.join(tmpDir, `${prefix}.cnf`);
    fs.writeFileSync(indexFile, '', 'utf8');
    fs.writeFileSync(serialFile, '1000\n', 'utf8');
    fs.writeFileSync(
      cnfPath,
      `[ ca ]
default_ca = CA_default

[ CA_default ]
dir = ${tmpDir}
database = ${indexFile}
serial = ${serialFile}
new_certs_dir = ${tmpDir}
default_md = sha256
policy = policy_anything
x509_extensions = v3_ca
copy_extensions = none

[ policy_anything ]
commonName = supplied

[ req ]
distinguished_name = dn
prompt = no

[ dn ]
CN = ${cn}

[ v3_ca ]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
`,
      'utf8',
    );
    runOpenssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', keyPath], tmpDir);
    runOpenssl(['req', '-new', '-key', keyPath, '-config', cnfPath, '-out', csrPath], tmpDir);
    runOpenssl(
      [
        'ca',
        '-batch',
        '-selfsign',
        '-config',
        cnfPath,
        '-keyfile',
        keyPath,
        '-in',
        csrPath,
        '-out',
        certPath,
        '-startdate',
        '20200101000000Z',
        '-enddate',
        '20350101000000Z',
        '-notext',
      ],
      tmpDir,
    );
    return {
      keyPath,
      certPath,
      certPem: fs.readFileSync(certPath, 'utf8'),
      key: crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8')),
    };
  };

  const rootCa = createRoot('root-ca', 'ProofChain Trusted Test Root CA');
  const rogueCa = createRoot('rogue-ca', 'Untrusted Rogue Root CA');

  const validTsa = signCertWithOpenssl({
    dir: tmpDir,
    prefix: 'valid-tsa',
    caCertPath: rootCa.certPath,
    caKeyPath: rootCa.keyPath,
    cn: 'ProofChain Valid TSA',
    extConfig: `basicConstraints = CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,timeStamping`,
    startDate: '20200101000000Z',
    endDate: '20350101000000Z',
  });

  const expiredTsa = signCertWithOpenssl({
    dir: tmpDir,
    prefix: 'expired-tsa',
    caCertPath: rootCa.certPath,
    caKeyPath: rootCa.keyPath,
    cn: 'ProofChain Expired TSA',
    extConfig: `basicConstraints = CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,timeStamping`,
    startDate: '20200101000000Z',
    endDate: '20220101000000Z',
  });

  const wrongEkuTsa = signCertWithOpenssl({
    dir: tmpDir,
    prefix: 'wrong-eku-tsa',
    caCertPath: rootCa.certPath,
    caKeyPath: rootCa.keyPath,
    cn: 'ProofChain Wrong EKU TSA',
    extConfig: `basicConstraints = CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning`,
    startDate: '20200101000000Z',
    endDate: '20350101000000Z',
  });

  const untrustedTsa = signCertWithOpenssl({
    dir: tmpDir,
    prefix: 'untrusted-tsa',
    caCertPath: rogueCa.certPath,
    caKeyPath: rogueCa.keyPath,
    cn: 'ProofChain Rogue TSA',
    extConfig: `basicConstraints = CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,timeStamping`,
    startDate: '20200101000000Z',
    endDate: '20350101000000Z',
  });

  return {
    tmpDir,
    rootCaCertPem: rootCa.certPem,
    rootCaKey: rootCa.key,
    validTsaCertPem: validTsa.certPem,
    validTsaKey: validTsa.key,
    expiredTsaCertPem: expiredTsa.certPem,
    expiredTsaKey: expiredTsa.key,
    wrongEkuTsaCertPem: wrongEkuTsa.certPem,
    wrongEkuTsaKey: wrongEkuTsa.key,
    untrustedTsaCertPem: untrustedTsa.certPem,
    untrustedTsaKey: untrustedTsa.key,
    cleanup: () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

/**
 * Constructs a real DER-encoded RFC 3161 TimeStampResp containing CMS SignedData + TSTInfo.
 */
export function buildMockTimeStampResp(params: {
  rootBytes: Buffer;
  nonceBytes: Buffer;
  certPem: string;
  key: crypto.KeyObject;
  caCertPem?: string;
  genTime?: Date;
}): Buffer {
  const genTime = params.genTime ?? new Date('2026-06-15T10:30:00Z');
  const shaAlgId = derSequence([derOid(OID_SHA256), derNull()]);
  const messageImprint = derSequence([shaAlgId, derOctetString(params.rootBytes)]);
  const policyOid = derOid('1.2.3.4.5.1');
  const serial = derIntegerNumber(10042);

  // TSTInfo ::= SEQUENCE { version(1), policy, messageImprint, serialNumber, genTime, accuracy?, ordering?, nonce }
  const tstInfo = derSequence([
    derIntegerNumber(1),
    policyOid,
    messageImprint,
    serial,
    derGeneralizedTime(genTime),
    derBoolean(false),
    derIntegerFromBuffer(params.nonceBytes),
  ]);

  const certObj = new crypto.X509Certificate(params.certPem);
  const embeddedCertBuffers = [certObj.raw];
  if (params.caCertPem) {
    embeddedCertBuffers.push(new crypto.X509Certificate(params.caCertPem).raw);
  }

  // Sign raw tstInfo directly (verifyRfc3161Token supports direct content signing when signedAttrs omitted)
  const signature = crypto.sign('sha256', tstInfo, params.key);

  const signerInfo = derSequence([
    derIntegerNumber(3), // version
    derOctetString(
      certObj.serialNumber ? Buffer.from(certObj.serialNumber, 'hex') : Buffer.from([1]),
    ),
    shaAlgId,
    derSequence([derOid(OID_ECDSA_SHA256)]),
    derOctetString(signature),
  ]);

  const encapContentInfo = derSequence([
    derOid(OID_ID_CT_TSTINFO),
    derWrap(0xa0, derOctetString(tstInfo)),
  ]);

  const signedData = derSequence([
    derIntegerNumber(3),
    derSet([shaAlgId]),
    encapContentInfo,
    derWrap(0xa0, Buffer.concat(embeddedCertBuffers)),
    derSet([signerInfo]),
  ]);

  const contentInfo = derSequence([derOid(OID_CMS_SIGNED_DATA), derWrap(0xa0, signedData)]);
  const pkiStatusInfo = derSequence([derIntegerNumber(0)]); // granted
  return derSequence([pkiStatusInfo, contentInfo]);
}

export { buildStoredZipBuffer } from '../../utils/zip';
