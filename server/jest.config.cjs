/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  moduleNameMapper: {
    '^#zlib$': '<rootDir>/../node_modules/unicode-trie/lib/zlib/node.js',
    '^#compression$': '<rootDir>/../node_modules/fontkit/src/compression/node.js',
  },
  transform: {
    '^.+\\.ts$': 'ts-jest',
    '^.+\\.m?js$': '<rootDir>/jest-esm-shim.cjs',
  },
  transformIgnorePatterns: [
    '/node_modules/(?!(fontkit|unicode-properties|unicode-trie|linebreak|restructure|dfa|clone|tiny-inflate|pako|brotli)/)',
  ],
  setupFiles: ['<rootDir>/src/__tests__/jest.env.ts'],
  clearMocks: true,
  verbose: true,
  testTimeout: 30000,
};
