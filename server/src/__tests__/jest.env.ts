import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';

const localRequire = createRequire(__filename);

process.env.NODE_ENV = 'test';

// Use local Homebrew mongod if installed to avoid downloading MongoDB binaries during tests
if (!process.env.MONGOMS_SYSTEM_BINARY && fs.existsSync('/opt/homebrew/bin/mongod')) {
  process.env.MONGOMS_SYSTEM_BINARY = '/opt/homebrew/bin/mongod';
}

// mongodb@7 dynamically calls `import('os')` inside resolveRuntimeAdapters, which fails inside Jest's CJS VM.
// Provide Node's `os` module via the driver's documented runtimeAdapters hook.
const mongooseDir = path.dirname(localRequire.resolve('mongoose/package.json'));
const mongodbDir = path.dirname(
  localRequire.resolve('mongodb/package.json', { paths: [mongooseDir, __dirname] }),
);
const runtimeAdapters = localRequire(path.join(mongodbDir, 'lib/runtime_adapters.js')) as {
  resolveRuntimeAdapters: (options?: {
    runtimeAdapters?: { os?: typeof os };
  }) => Promise<{ os: typeof os }>;
};
runtimeAdapters.resolveRuntimeAdapters = async (options) => ({
  os: options?.runtimeAdapters?.os ?? os,
});
