const { expect } = require('chai');
const knex = require('../../../knex');

describe('raw queries', () => {
  const db = knex({ client: 'pg' });

  describe('when the sql is null or undefined (#6175)', () => {
    it('throws a descriptive error instead of a TypeError', () => {
      expect(() => db.raw(null).toSQL()).to.throw(
        'Cannot build a raw query without a SQL statement; received null.'
      );
      expect(() => db.raw(undefined).toSQL()).to.throw(
        'Cannot build a raw query without a SQL statement; received undefined.'
      );
    });

    it('does not silently drop a where clause', () => {
      const build = () => db('t').where(db.raw(null)).toString();

      expect(build).to.throw(
        'Cannot build a raw query without a SQL statement; received null.'
      );

      let built = null;
      try {
        built = build();
      } catch (error) {
        built = null;
      }
      expect(built).to.not.equal('select * from "t"');
    });

    it('does not silently drop a whereIn clause', () => {
      expect(() => db('t').whereIn(db.raw(null), [1, 2]).toString()).to.throw(
        'Cannot build a raw query without a SQL statement; received null.'
      );
    });

    it('still builds raw queries that have a sql statement', () => {
      expect(
        db('t')
          .where(db.raw('?? = ?', ['a', 1]))
          .toString()
      ).to.equal('select * from "t" where "a" = 1');
      expect(db.raw('').toSQL().sql).to.equal('');
      expect(db.raw('select 1').toSQL().sql).to.equal('select 1');
    });
  });

  describe('table.check() with a null or undefined predicate (#6175)', () => {
    const build = (predicate) =>
      db.schema
        .createTable('t', (table) => {
          table.integer('age');
          table.check(predicate);
        })
        .toString();

    it('throws a descriptive error for a null predicate', () => {
      expect(() => build(null)).to.throw(
        'table.check() requires a SQL predicate; received null.'
      );
    });

    it('throws a descriptive error for an undefined predicate', () => {
      expect(() => build(undefined)).to.throw(
        'table.check() requires a SQL predicate; received undefined.'
      );
    });

    it('still builds a check constraint with a predicate', () => {
      expect(build('age > 0')).to.equal(
        'create table "t" ("age" integer, check (age > 0))'
      );
    });
  });
});
