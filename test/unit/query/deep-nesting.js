'use strict';

const { expect } = require('chai');
const knex = require('../../../knex');

describe('deeply nested queries', function () {
  const db = knex({ client: 'sqlite3', useNullAsDefault: true });

  function nestedWhereIn(depth) {
    let query = db('t').select('*').where('id', 1);
    for (let i = 0; i < depth; i++) {
      const inner = query;
      query = db('t')
        .select('*')
        .where(function () {
          this.whereIn('id', inner);
        });
    }
    return query;
  }

  function nestedGroups(depth) {
    let group = (builder) => builder.where('id', 1);
    for (let i = 0; i < depth; i++) {
      const inner = group;
      group = (builder) => builder.where(inner);
    }
    return db('t').where(group);
  }

  it('compiles moderately nested subqueries', function () {
    const sql = nestedWhereIn(50).toSQL().sql;
    expect(sql.split('in (select').length - 1).to.equal(50);
  });

  it('throws a clear error instead of a RangeError for deep subqueries', function () {
    expect(() => nestedWhereIn(5000).toSQL()).to.throw(
      Error,
      'Unable to compile query: the query is nested too deeply'
    );
  });

  it('throws a clear error instead of a RangeError for deep groups', function () {
    expect(() => nestedGroups(20000).toSQL()).to.throw(
      Error,
      'Unable to compile query: the query is nested too deeply'
    );
  });

  it('does not change other errors', function () {
    expect(() => db('t').where('id', undefined).toSQL()).to.throw(
      'Undefined binding(s) detected'
    );
  });
});
