// Requiere TEST_DATABASE_URL preparado por scripts/test-db.mjs.
export default {
  testEnvironment: 'node',
  transform: {},
  testMatch: ['<rootDir>/test/integration/*.test.mjs'],
  testTimeout: 20000,
};
