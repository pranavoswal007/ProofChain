import fs from 'fs';

process.env.NODE_ENV = 'test';

// Use local Homebrew mongod if installed to avoid downloading MongoDB binaries during tests
if (!process.env.MONGOMS_SYSTEM_BINARY && fs.existsSync('/opt/homebrew/bin/mongod')) {
  process.env.MONGOMS_SYSTEM_BINARY = '/opt/homebrew/bin/mongod';
}
