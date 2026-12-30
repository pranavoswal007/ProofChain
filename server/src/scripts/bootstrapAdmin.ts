import bcrypt from 'bcryptjs';
import readline from 'readline';
import { connectDB, disconnectDB } from '../config/db';
import { Organization, User } from '../models';
import { DEMO_DEFAULT_PASSWORD } from '../services/auth.service';
import { ensureUserParty } from '../services/party.service';

export interface BootstrapAdminInput {
  orgName: string;
  name: string;
  email: string;
  password: string;
  currency?: string;
}

export interface BootstrapAdminResult {
  ok: true;
  orgId: string;
  orgSlug: string;
  adminId: string;
  email: string;
  role: 'Admin';
}

function slugifyOrg(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${base || 'org'}-${Date.now().toString(36)}`;
}

async function promptHiddenPassword(promptLabel: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      'BOOTSTRAP_ADMIN_PASSWORD env var is required when running bootstrap:admin non-interactively',
    );
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });
  return new Promise<string>((resolve) => {
    const stdout = process.stdout;
    const stdin = process.stdin;
    let muted = true;
    const onData = (char: Buffer) => {
      const str = char.toString('utf8');
      if (str === '\r' || str === '\n' || str === '\u0004') {
        muted = false;
      } else if (muted) {
        stdout.write('\x1B[2K\x1B[200D' + promptLabel);
      }
    };
    stdin.on('data', onData);
    rl.question(promptLabel, (answer) => {
      stdin.removeListener('data', onData);
      rl.close();
      stdout.write('\n');
      resolve(answer);
    });
  });
}

function parseArgs(argv: string[]): Partial<BootstrapAdminInput> {
  const out: Partial<BootstrapAdminInput> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--org' && argv[i + 1]) {
      out.orgName = argv[++i]!;
    } else if (arg === '--name' && argv[i + 1]) {
      out.name = argv[++i]!;
    } else if (arg === '--email' && argv[i + 1]) {
      out.email = argv[++i]!;
    } else if (arg === '--currency' && argv[i + 1]) {
      out.currency = argv[++i]!;
    }
  }
  return out;
}

export async function bootstrapInitialAdmin(
  input: BootstrapAdminInput,
): Promise<BootstrapAdminResult> {
  const email = input.email.trim().toLowerCase();
  const orgName = input.orgName.trim();
  const name = input.name.trim();
  const password = input.password;

  if (!orgName || orgName.length < 2) {
    throw new Error('Organization name is required (--org or BOOTSTRAP_ORG_NAME)');
  }
  if (!name || name.length < 2) {
    throw new Error('Admin name is required (--name or BOOTSTRAP_ADMIN_NAME)');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Valid admin email is required (--email or BOOTSTRAP_ADMIN_EMAIL)');
  }
  if (email.endsWith('@proofchain.demo')) {
    throw new Error('Refusing to bootstrap a @proofchain.demo account');
  }
  if (!password || password.length < 12) {
    throw new Error('Bootstrap password must be at least 12 characters');
  }
  if (password === DEMO_DEFAULT_PASSWORD) {
    throw new Error('Refusing to bootstrap with the demo default password');
  }

  const existingUser = await User.findOne({ email }).lean();
  if (existingUser) {
    throw new Error(`Admin user already exists for email ${email}`);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const org = await Organization.create({
    name: orgName,
    slug: slugifyOrg(orgName),
    settings: {
      currency: input.currency?.trim() || 'INR',
    },
  });

  const admin = await User.create({
    name,
    email,
    passwordHash,
    role: 'Admin',
    orgId: org._id,
  });

  await ensureUserParty({
    orgId: org._id,
    userId: admin._id.toString(),
    name: admin.name,
    email: admin.email,
  });

  return {
    ok: true,
    orgId: org._id.toString(),
    orgSlug: org.slug,
    adminId: admin._id.toString(),
    email: admin.email,
    role: 'Admin',
  };
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const orgName = cli.orgName || process.env.BOOTSTRAP_ORG_NAME || '';
  const name = cli.name || process.env.BOOTSTRAP_ADMIN_NAME || 'Initial Admin';
  const email = cli.email || process.env.BOOTSTRAP_ADMIN_EMAIL || '';
  const currency = cli.currency || process.env.BOOTSTRAP_ORG_CURRENCY || 'INR';
  const password =
    process.env.BOOTSTRAP_ADMIN_PASSWORD ||
    (await promptHiddenPassword('Admin password (>=12 chars): '));

  await connectDB();
  try {
    const result = await bootstrapInitialAdmin({
      orgName,
      name,
      email,
      password,
      currency,
    });
    // Never log or print password
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await disconnectDB();
  }
}

if (require.main === module) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[bootstrap:admin] Failed: ${msg}`);
    process.exit(1);
  });
}
