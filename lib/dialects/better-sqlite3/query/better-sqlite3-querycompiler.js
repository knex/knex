// Better SQLite3 Query Compiler
// ------
const assert = require('assert');
const isPlainObject = require('lodash/isPlainObject');
const isEmpty = require('lodash/isEmpty');
const QueryCompiler_SQLite3 = require('../../sqlite3/query/sqlite-querycompiler');

const isPlainObjectOrArray = (value) =>
  isPlainObject(value) || Array.isArray(value);

// Mirrors the validation the MySQL compiler has had since #1227: an object or
// array value in a where clause is not a bindable value, so reject it while the
// query is built instead of letting the driver fail on an invalid binding.
class QueryCompiler_BetterSQLite3 extends QueryCompiler_SQLite3 {
  whereBasic(statement) {
    assert(
      !isPlainObjectOrArray(statement.value),
      'The values in where clause must not be object or array.'
    );

    return super.whereBasic(statement);
  }

  whereRaw(statement) {
    assert(
      isEmpty(statement.value.bindings) ||
        !Object.values(statement.value.bindings).some(isPlainObjectOrArray),
      'The values in where clause must not be object or array.'
    );

    return super.whereRaw(statement);
  }
}

module.exports = QueryCompiler_BetterSQLite3;
