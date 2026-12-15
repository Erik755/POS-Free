// The primary suite is plain node:test, which runs with no installs at all.
// This config keeps vitest pointed at the vitest spec so `npm run test:vitest`
// does not try to run the node:test files.

export default {
  test: {
    include: ['test/vitest/**/*.spec.js'],
  },
};
