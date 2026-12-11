'use strict';
const expect = require('chai').expect;
const knex = require('../../../knex');

describe('sqlite3 unit tests', () => {
  describe('pool.max warning', () => {
    function warningsFor(pool) {
      const warnings = [];
      const instance = knex({
        client: 'sqlite3',
        useNullAsDefault: true,
        connection: { filename: ':memory:' },
        pool,
        log: { warn: (msg) => warnings.push(msg) },
      });
      instance.destroy();
      return warnings.filter((w) => /pool\.max/.test(w));
    }

    it('warns when pool.max is greater than 1', () => {
      expect(warningsFor({ min: 0, max: 10 })).to.have.length(1);
    });

    it('does not warn with the default pool', () => {
      expect(warningsFor(undefined)).to.have.length(0);
    });

    it('does not warn when pool.max is 1', () => {
      expect(warningsFor({ min: 0, max: 1 })).to.have.length(0);
    });

    it('does not warn when connections are configured in afterCreate', () => {
      const afterCreate = (conn, done) => done(null, conn);
      expect(warningsFor({ min: 0, max: 4, afterCreate })).to.have.length(0);
    });
  });
});
