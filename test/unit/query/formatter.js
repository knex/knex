const { expect } = require('chai');
const sinon = require('sinon');
const Formatter = require('../../../lib/formatter');
const {
  getAliasSeparatorIndex,
} = require('../../../lib/formatter/wrappingFormatter');
const {
  replaceRawArrBindings,
} = require('../../../lib/formatter/rawFormatter');
const Client = require('../../../lib/client');
const PGClient = require('../../../lib/dialects/postgres');
const MySQLClient = require('../../../lib/dialects/mysql');
const SQLite3Client = require('../../../lib/dialects/sqlite3');

describe('formatter', () => {
  const queryContext = () => {
    return {};
  };
  const client = new Client({ client: 'generic' });
  const formatter = new Formatter(client, { queryContext });

  it('correctly handles single column value', () => {
    const columns = formatter.columnize('columnName');
    expect(columns).to.equal('"columnName"');
  });

  it('correctly handles multiple column values', () => {
    const columns = formatter.columnize(['columnName1', 'columnName2']);
    expect(columns).to.equal('"columnName1", "columnName2"');
  });

  it('correctly handles null', () => {
    const columns = formatter.columnize(null);
    expect(columns).to.equal('');
  });

  it('correctly handles empty array', () => {
    const columns = formatter.columnize([]);
    expect(columns).to.equal('');
  });

  it('correctly handles dotted identifiers with case-insensitive aliases', () => {
    const wrapped = formatter.wrap('schema.table AS alias');
    expect(wrapped).to.equal('"schema"."table" as "alias"');
  });

  describe('getAliasSeparatorIndex', () => {
    it('finds aliases case-insensitively', () => {
      expect(getAliasSeparatorIndex('foo as bar')).to.equal(3);
      expect(getAliasSeparatorIndex('foo AS bar')).to.equal(3);
      expect(getAliasSeparatorIndex('foo aS bar')).to.equal(3);
    });

    it('only treats as as an alias when surrounded by spaces', () => {
      expect(getAliasSeparatorIndex('foo asbar')).to.equal(-1);
      expect(getAliasSeparatorIndex('fooas bar')).to.equal(-1);
      expect(getAliasSeparatorIndex('foo As.bar')).to.equal(-1);
    });
  });

  describe('replaceRawArrBindings', () => {
    const pgClient = new PGClient({ client: 'pg' });
    const compile = (sql, bindings = [], targetClient = pgClient) =>
      replaceRawArrBindings({ sql, bindings, queryContext }, targetClient);

    it('replaces value, identifier, and escaped placeholders', () => {
      expect(compile('select 1')).to.deep.equal({
        method: 'raw',
        sql: 'select 1',
        bindings: [],
      });
      expect(
        compile('select ?? from ?? where data \\? ? and id = ?', [
          'name',
          'users',
          'key',
          42,
        ])
      ).to.deep.equal({
        method: 'raw',
        sql: 'select "name" from "users" where data \\? ? and id = ?',
        bindings: ['key', 42],
      });
    });

    it('handles backslash and adjacent placeholder edge cases', () => {
      const cases = [
        ['a\\?b', [], 'a\\?b', []],
        ['a\\??b', [1], 'a?b', [1]],
        ['a\\\\?b', [], 'a\\\\?b', []],
        ['\\\\??', [1], '\\?', [1]],
        ['\\???', [1, 2], '??', [1, 2]],
        ['??', ['col'], '"col"', []],
        ['???', ['col', 7], '"col"?', [7]],
        ['?\\', [1], '?\\', [1]],
      ];
      for (const [sql, bindings, expectedSql, expectedBindings] of cases) {
        expect(compile(sql, bindings)).to.deep.equal({
          method: 'raw',
          sql: expectedSql,
          bindings: expectedBindings,
        });
      }
    });

    it('throws on binding count mismatch', () => {
      expect(() => compile('select 1', [1])).to.throw(
        'Expected 1 bindings, saw 0'
      );
      expect(() => compile('select ?, ?', [1])).to.throw(
        'Expected 1 bindings, saw 2'
      );
    });

    it('coerces replacement values via toString and handles non-string sql', () => {
      const customClient = Object.create(pgClient);
      const valueOf = sinon.stub().returns(1);
      customClient.parameter = () => ({
        toString: () => 'CURRENT_DATE',
        valueOf,
      });
      expect(compile('select ?', ['ignored'], customClient).sql).to.equal(
        'select CURRENT_DATE'
      );
      expect(valueOf.called).to.equal(false);

      const boxed = compile(new String('select 1'));
      expect(boxed.sql).to.equal('select 1');
      expect(typeof boxed.sql).to.equal('string');
      expect(compile(new String('select ?'), [1])).to.deep.equal({
        method: 'raw',
        sql: 'select ?',
        bindings: [1],
      });

      expect(() => compile(['select 1'])).to.throw(TypeError);
      expect(() => compile(null)).to.throw(TypeError);
      expect(() => compile(undefined)).to.throw(TypeError);
    });
  });

  describe('wrapIdentifierImpl', () => {
    const pgClient = new PGClient({ client: 'pg' });
    const mysqlClient = new MySQLClient({ client: 'mysql' });
    const sqliteClient = new SQLite3Client({
      client: 'sqlite3',
      useNullAsDefault: true,
    });

    it('wraps plain, wildcard, escaped, and array-accessor identifiers', () => {
      expect(client.wrapIdentifierImpl('*')).to.equal('*');
      expect(client.wrapIdentifierImpl('users')).to.equal('"users"');
      expect(client.wrapIdentifierImpl('a"b')).to.equal('"a""b"');

      expect(pgClient.wrapIdentifierImpl('*')).to.equal('*');
      expect(pgClient.wrapIdentifierImpl('users')).to.equal('"users"');
      expect(pgClient.wrapIdentifierImpl('a"b')).to.equal('"a""b"');
      expect(pgClient.wrapIdentifierImpl('tags[1]')).to.equal('"tags"[1]');
      expect(pgClient.wrapIdentifierImpl('a"b[12]')).to.equal('"a""b"[12]');
      expect(pgClient.wrapIdentifierImpl('tags[abc]')).to.equal('"tags[abc]"');
      expect(pgClient.wrapIdentifierImpl('tags[1][2]tail')).to.equal(
        '"tags"[1]'
      );
      expect(pgClient.wrapIdentifierImpl('*[1]')).to.equal('"*"[1]');

      for (const backtickClient of [mysqlClient, sqliteClient]) {
        expect(backtickClient.wrapIdentifierImpl('*')).to.equal('*');
        expect(backtickClient.wrapIdentifierImpl('users')).to.equal('`users`');
        expect(backtickClient.wrapIdentifierImpl('a`b')).to.equal('`a``b`');
      }
    });

    it('handles non-string identifier inputs', () => {
      const cases = [
        [client, new String('users'), '"users"'],
        [pgClient, new String('users'), '"users"'],
        [pgClient, new String('tags[1]'), '"tags"[1]'],
        [mysqlClient, new String('users'), '`users`'],
        [sqliteClient, new String('users'), '`users`'],
      ];
      for (const [targetClient, input, expected] of cases) {
        expect(targetClient.wrapIdentifierImpl(input)).to.equal(expected);
      }
      for (const targetClient of [
        client,
        pgClient,
        mysqlClient,
        sqliteClient,
      ]) {
        expect(() => targetClient.wrapIdentifierImpl(['a"b'])).to.throw(
          TypeError
        );
        expect(() => targetClient.wrapIdentifierImpl(null)).to.throw(TypeError);
      }
    });
  });

  describe('postgres positionBindings', () => {
    const pgClient = new PGClient({ client: 'pg' });

    it('replaces unescaped placeholders and handles backslash escapes', () => {
      expect(pgClient.positionBindings('BEGIN;')).to.equal('BEGIN;');
      expect(
        pgClient.positionBindings('select * from t where a = ? and b = ?')
      ).to.equal('select * from t where a = $1 and b = $2');
      expect(
        pgClient.positionBindings('select * from t where j \\? ? and k = ?')
      ).to.equal('select * from t where j ? $1 and k = $2');
      expect(pgClient.positionBindings('a\\\\?b\\\\\\?c\\??d?\\?')).to.equal(
        'a$1b?c?$2d$3?'
      );
      expect(pgClient.positionBindings('??')).to.equal('$1$2');
      expect(pgClient.positionBindings('?\\')).to.equal('$1\\');
    });

    it('handles non-string sql inputs', () => {
      const boxed = pgClient.positionBindings(new String('BEGIN;'));
      expect(boxed).to.equal('BEGIN;');
      expect(typeof boxed).to.equal('string');
      expect(pgClient.positionBindings(new String('select ?'))).to.equal(
        'select $1'
      );
      expect(() => pgClient.positionBindings(['BEGIN;'])).to.throw(TypeError);
      expect(() => pgClient.positionBindings(null)).to.throw(TypeError);
      expect(() => pgClient.positionBindings(undefined)).to.throw(TypeError);
    });
  });
});
