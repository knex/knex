'use strict';

const { expect } = require('chai');

const { TEST_TIMESTAMP } = require('../../../util/constants');
const {
  isPostgreSQL,
  isMysql,
  isMariaDB,
  isOracle,
  isMssql,
} = require('../../../util/db-helpers');
const {
  getAllDbs,
  getKnexForDb,
} = require('../../util/knex-instance-provider');
const logger = require('../../../integration/logger');
const {
  dropTables,
  createAccounts,
} = require('../../../util/tableCreatorHelper');
const { insertAccounts } = require('../../../util/dataInsertHelper');
const { assertNumber } = require('../../../util/assertHelper');

let TEST_USER_ROW;

describe('Updates', function () {
  getAllDbs().forEach((db) => {
    describe(db, () => {
      let knex;
      let accountId1;

      before(async () => {
        knex = logger(getKnexForDb(db));
        await dropTables(knex);
        await createAccounts(knex);
      });

      after(async () => {
        await dropTables(knex);
        return knex.destroy();
      });

      beforeEach(async () => {
        await knex('accounts').truncate();
        await insertAccounts(knex);
        const accounts = await knex('accounts').select().where({
          email: 'test1@example.com',
        });
        TEST_USER_ROW = {
          ...accounts[0],
          created_at: TEST_TIMESTAMP,
          updated_at: TEST_TIMESTAMP,
        };
        accountId1 = TEST_USER_ROW.id;
      });

      it('should handle updates', async function () {
        await knex('accounts')
          .where('id', 1)
          .update({
            first_name: 'User',
            last_name: 'Test',
            email: 'test100@example.com',
          })
          .testSql(function (tester) {
            tester(
              'mysql',
              'update `accounts` set `first_name` = ?, `last_name` = ?, `email` = ? where `id` = ?',
              ['User', 'Test', 'test100@example.com', 1],
              1
            );
            tester(
              'pg',
              'update "accounts" set "first_name" = ?, "last_name" = ?, "email" = ? where "id" = ?',
              ['User', 'Test', 'test100@example.com', 1],
              1
            );
            tester(
              'pg-redshift',
              'update "accounts" set "first_name" = ?, "last_name" = ?, "email" = ? where "id" = ?',
              ['User', 'Test', 'test100@example.com', 1],
              1
            );
            tester(
              'sqlite3',
              'update `accounts` set `first_name` = ?, `last_name` = ?, `email` = ? where `id` = ?',
              ['User', 'Test', 'test100@example.com', 1],
              1
            );
            tester(
              'mssql',
              'update [accounts] set [first_name] = ?, [last_name] = ?, [email] = ? where [id] = ?;select @@rowcount',
              ['User', 'Test', 'test100@example.com', 1],
              1
            );
          });
      });

      it('#5738 should handle update with comments', async function () {
        await knex('accounts')
          .where('id', 1)
          .update({
            first_name: 'User',
            last_name: 'Test',
            email: 'test100@example.com',
          })
          .comment('update in account')
          .testSql(function (tester) {
            tester(
              'mysql',
              '/* update in account */ update `accounts` set `first_name` = ?, `last_name` = ?, `email` = ? where `id` = ?',
              ['User', 'Test', 'test100@example.com', 1],
              1
            );
          });
      });

      it('should allow for null updates', async function () {
        await knex('accounts')
          .where('id', 1000)
          .update({
            email: 'test100@example.com',
            first_name: null,
            last_name: 'Test',
          })
          .testSql(function (tester) {
            tester(
              'mysql',
              'update `accounts` set `email` = ?, `first_name` = ?, `last_name` = ? where `id` = ?',
              ['test100@example.com', null, 'Test', 1000],
              0
            );
            tester(
              'mssql',
              'update [accounts] set [email] = ?, [first_name] = ?, [last_name] = ? where [id] = ?;select @@rowcount',
              ['test100@example.com', null, 'Test', 1000],
              0
            );
          });
      });

      it('should immediately return updated value for other connections when updating row to DB returns', async function () {
        const res = await knex('accounts');

        async function runTest() {
          return Promise.all(
            res.map(async (origRow) => {
              await knex.transaction(
                async (trx) =>
                  await trx('accounts')
                    .where('id', origRow.id)
                    .update({ balance: 654 })
              );

              const updatedRow = await knex('accounts').where('id', origRow.id);

              expect(updatedRow[0].balance).to.equal(654);

              await knex.transaction(
                async (trx) =>
                  await trx('accounts')
                    .where('id', origRow.id)
                    .update({ balance: origRow.balance })
              );

              const updatedRow2 = await knex('accounts').where(
                'id',
                origRow.id
              );

              expect(updatedRow2[0].balance).to.equal(origRow.balance);
            })
          );
        }

        // run few times to try to catch the problem
        for (let i = 0; i <= 20; i++) {
          await runTest();
        }
      });

      it('should increment a value', async function () {
        const accounts = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        const rowsAffected = await knex('accounts')
          .where('id', accountId1)
          .increment('logins');
        expect(rowsAffected).to.equal(1);
        const accounts2 = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        assertNumber(
          knex,
          accounts2[0].logins,
          parseInt(accounts[0].logins) + 1
        );
      });

      it('should increment a negative value', async function () {
        const accounts = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        const rowsAffected = await knex('accounts')
          .where('id', accountId1)
          .increment('logins', -2);
        expect(rowsAffected).to.equal(1);
        const accounts2 = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        assertNumber(knex, accounts2[0].logins, accounts[0].logins - 2);
      });

      it('should increment a float value', async function () {
        const accounts = await knex('accounts')
          .select('balance')
          .where('id', accountId1);
        const rowsAffected = await knex('accounts')
          .where('id', accountId1)
          .increment('balance', 22.53);
        expect(rowsAffected).to.equal(1);
        const accounts2 = await knex('accounts')
          .select('balance')
          .where('id', accountId1);
        expect(accounts[0].balance + 22.53).to.be.closeTo(
          accounts2[0].balance,
          0.001
        );
      });

      it('should decrement a value', async function () {
        const accounts = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        const rowsAffected = await knex('accounts')
          .where('id', accountId1)
          .decrement('logins');
        expect(rowsAffected).to.equal(1);
        const accounts2 = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        assertNumber(knex, accounts2[0].logins, accounts[0].logins - 1);
      });

      it('should decrement a negative value', async function () {
        const accounts = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        const rowsAffected = await knex('accounts')
          .where('id', accountId1)
          .decrement('logins', -2);
        expect(rowsAffected).to.equal(1);
        const accounts2 = await knex('accounts')
          .select('logins')
          .where('id', accountId1);
        assertNumber(
          knex,
          accounts2[0].logins,
          parseInt(accounts[0].logins) + 2
        );
      });

      it('should decrement a float value', async function () {
        const accounts = await knex('accounts')
          .select('balance')
          .where('id', accountId1);

        const rowsAffected = await knex('accounts')
          .where('id', accountId1)
          .decrement('balance', 10.29);
        expect(rowsAffected).to.equal(1);
        const accounts2 = await knex('accounts')
          .select('balance')
          .where('id', accountId1);
        expect(accounts[0].balance - 10.29).to.be.closeTo(
          accounts2[0].balance,
          0.001
        );
      });

      it('should allow query builder as update value', async function () {
        // mysql does not support this subquery syntax
        if (isMysql(knex) || isOracle(knex)) {
          return this.skip();
        }
        await knex('accounts')
          .where('id', accountId1)
          .update(
            'balance',
            knex('accounts').select('balance').where('id', accountId1)
          )
          .testSql(function (tester) {
            tester(
              'mysql',
              'update `accounts` set `balance` = (select `balance` from `accounts` where `id` = ?) where `id` = ?',
              [accountId1, accountId1],
              1
            );
            tester(
              'pg',
              'update "accounts" set "balance" = (select "balance" from "accounts" where "id" = ?) where "id" = ?',
              [accountId1, accountId1],
              1
            );
            tester(
              'cockroachdb',
              'update "accounts" set "balance" = (select "balance" from "accounts" where "id" = ?) where "id" = ?',
              [accountId1, accountId1],
              1
            );
            tester(
              'pg-redshift',
              'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ?',
              [accountId1, accountId1],
              1
            );
            tester(
              'sqlite3',
              'update `accounts` set `balance` = (select `balance` from `accounts` where `id` = ?) where `id` = ?',
              [accountId1, accountId1],
              1
            );
            tester(
              'mssql',
              'update [accounts] set [balance] = (select [balance] from [accounts] where [id] = ?) where [id] = ?;select @@rowcount',
              [accountId1, accountId1],
              1
            );
          });
      });

      it('should allow query builder with returning as update value', async function () {
        // mysql / cockroach do not not support this subquery syntax
        if (isMysql(knex) || isOracle(knex)) {
          return this.skip();
        }
        await knex('accounts')
          .where('id', accountId1)
          .update(
            'balance',
            knex('accounts').select('balance').where('id', accountId1),
            '*'
          )
          .testSql(function (tester) {
            tester(
              'mysql',
              'update `accounts` set `balance` = (select `balance` from `accounts` where `id` = ?) where `id` = ? returning *',
              [accountId1, accountId1],
              1
            );
            tester(
              'pg',
              'update "accounts" set "balance" = (select "balance" from "accounts" where "id" = ?) where "id" = ? returning *',
              [accountId1, accountId1],
              [TEST_USER_ROW]
            );
            tester(
              'cockroachdb',
              'update "accounts" set "balance" = (select "balance" from "accounts" where "id" = ?) where "id" = ? returning *',
              [accountId1, accountId1],
              [TEST_USER_ROW]
            );
            tester(
              'pg-redshift',
              'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning *',
              [accountId1, accountId1],
              [TEST_USER_ROW]
            );
            tester(
              'sqlite3',
              'update `accounts` set `balance` = (select `balance` from `accounts` where `id` = ?) where `id` = ? returning *',
              [accountId1, accountId1],
              [TEST_USER_ROW]
            );
            tester(
              'mssql',
              'update [accounts] set [balance] = (select [balance] from [accounts] where [id] = ?) output inserted.* where [id] = ?',
              [accountId1, accountId1],
              [TEST_USER_ROW]
            );
          });
      });

      it('should allow returning for updates', async function () {
        await knex('accounts').where('id', accountId1).update({
          balance: 12.240000000000002,
        });

        await knex('accounts')
          .where('id', accountId1)
          .update(
            {
              email: 'test100@example.com',
              first_name: 'UpdatedUser',
              last_name: 'UpdatedTest',
            },
            '*'
          )
          .testSql(function (tester) {
            tester(
              'mysql',
              'update `accounts` set `email` = ?, `first_name` = ?, `last_name` = ? where `id` = ?',
              ['test100@example.com', 'UpdatedUser', 'UpdatedTest', 1],
              1
            );
            tester(
              'pg',
              'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning *',
              ['test100@example.com', 'UpdatedUser', 'UpdatedTest', '1'],
              [
                {
                  ...TEST_USER_ROW,
                  balance: 12.24,
                  first_name: 'UpdatedUser',
                  last_name: 'UpdatedTest',
                  email: 'test100@example.com',
                },
              ]
            );
            tester(
              'cockroachdb',
              'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning *',
              ['test100@example.com', 'UpdatedUser', 'UpdatedTest', accountId1],
              [
                {
                  ...TEST_USER_ROW,
                  first_name: 'UpdatedUser',
                  last_name: 'UpdatedTest',
                  email: 'test100@example.com',
                  balance: 12.24,
                },
              ]
            );
            tester(
              'pg-redshift',
              'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ?',
              ['test100@example.com', 'UpdatedUser', 'UpdatedTest', 1],
              1
            );
            tester(
              'sqlite3',
              'update `accounts` set `email` = ?, `first_name` = ?, `last_name` = ? where `id` = ? returning *',
              ['test100@example.com', 'UpdatedUser', 'UpdatedTest', 1],
              [
                {
                  ...TEST_USER_ROW,
                  first_name: 'UpdatedUser',
                  last_name: 'UpdatedTest',
                  email: 'test100@example.com',
                  balance: 12.240000000000002,
                },
              ]
            );
            tester(
              'oracledb',
              'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning "ROWID" into ?',
              [
                'test100@example.com',
                'UpdatedUser',
                'UpdatedTest',
                1,
                (v) => v.toString() === '[object ReturningHelper:ROWID]',
              ],
              [
                {
                  ...TEST_USER_ROW,
                  first_name: 'UpdatedUser',
                  last_name: 'UpdatedTest',
                  email: 'test100@example.com',
                  balance: 12.24,
                },
              ]
            );
            tester(
              'mssql',
              'update [accounts] set [email] = ?, [first_name] = ?, [last_name] = ? output inserted.* where [id] = ?',
              ['test100@example.com', 'UpdatedUser', 'UpdatedTest', '1'],
              [
                {
                  ...TEST_USER_ROW,
                  first_name: 'UpdatedUser',
                  last_name: 'UpdatedTest',
                  email: 'test100@example.com',
                  balance: 12.240000000000002,
                },
              ]
            );
          });
      });

      it('should produce correct binding order when updating with a raw in returning in mssql', async function () {
        if (!isMssql(knex)) {
          return this.skip();
        }

        await knex('accounts')
          .where('id', accountId1)
          .update({ email: 'test100@example.com' }, [
            'email',
            knex.raw('? as marker', ['MARK']),
          ])
          .testSql(function (tester) {
            tester(
              'mssql',
              'update [accounts] set [email] = ? output inserted.[email], inserted.? as marker where [id] = ?',
              ['test100@example.com', 'MARK', accountId1],
              [{ email: 'test100@example.com', marker: 'MARK' }]
            );
          });
      });

      it('should allow returning for updates with specific transaction', async function () {
        await knex('accounts').where('id', accountId1).update({
          balance: 12.240000000000002,
        });

        await knex.transaction(function (tr) {
          return knex('accounts')
            .transacting(tr)
            .where('id', accountId1)
            .update(
              {
                email: 'test100@example.com',
                first_name: 'UpdatedUser',
                last_name: 'UpdatedTest',
              },
              '*'
            )
            .testSql(function (tester) {
              tester(
                'mysql',
                'update `accounts` set `email` = ?, `first_name` = ?, `last_name` = ? where `id` = ?',
                ['test100@example.com', 'UpdatedUser', 'UpdatedTest', 1],
                1
              );
              tester(
                'pg',
                'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning *',
                ['test100@example.com', 'UpdatedUser', 'UpdatedTest', '1'],
                [
                  {
                    id: '1',
                    first_name: 'UpdatedUser',
                    last_name: 'UpdatedTest',
                    email: 'test100@example.com',
                    logins: 1,
                    balance: 12.24,
                    about: 'Lorem ipsum Dolore labore incididunt enim.',
                    created_at: TEST_TIMESTAMP,
                    updated_at: TEST_TIMESTAMP,
                    phone: null,
                  },
                ]
              );
              tester(
                'cockroachdb',
                'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning *',
                [
                  'test100@example.com',
                  'UpdatedUser',
                  'UpdatedTest',
                  accountId1,
                ],
                [
                  {
                    id: accountId1,
                    first_name: 'UpdatedUser',
                    last_name: 'UpdatedTest',
                    email: 'test100@example.com',
                    logins: '1',
                    balance: 12.24,
                    about: 'Lorem ipsum Dolore labore incididunt enim.',
                    created_at: TEST_TIMESTAMP,
                    updated_at: TEST_TIMESTAMP,
                    phone: null,
                  },
                ]
              );
              tester(
                'pg-redshift',
                'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ?',
                ['test100@example.com', 'UpdatedUser', 'UpdatedTest', 1],
                1
              );
              tester(
                'sqlite3',
                'update `accounts` set `email` = ?, `first_name` = ?, `last_name` = ? where `id` = ? returning *',
                ['test100@example.com', 'UpdatedUser', 'UpdatedTest', 1],
                [
                  {
                    id: 1,
                    first_name: 'UpdatedUser',
                    last_name: 'UpdatedTest',
                    email: 'test100@example.com',
                    logins: 1,
                    balance: 12.240000000000002,
                    about: 'Lorem ipsum Dolore labore incididunt enim.',
                    created_at: TEST_TIMESTAMP,
                    updated_at: TEST_TIMESTAMP,
                    phone: null,
                  },
                ]
              );
              tester(
                'oracledb',
                'update "accounts" set "email" = ?, "first_name" = ?, "last_name" = ? where "id" = ? returning "ROWID" into ?',
                [
                  'test100@example.com',
                  'UpdatedUser',
                  'UpdatedTest',
                  1,
                  (v) => v.toString() === '[object ReturningHelper:ROWID]',
                ],
                [
                  {
                    id: accountId1,
                    first_name: 'UpdatedUser',
                    last_name: 'UpdatedTest',
                    email: 'test100@example.com',
                    logins: 1,
                    balance: 12.24,
                    about: 'Lorem ipsum Dolore labore incididunt enim.',
                    created_at: TEST_TIMESTAMP,
                    updated_at: TEST_TIMESTAMP,
                    phone: null,
                  },
                ]
              );
              tester(
                'mssql',
                'update [accounts] set [email] = ?, [first_name] = ?, [last_name] = ? output inserted.* where [id] = ?',
                ['test100@example.com', 'UpdatedUser', 'UpdatedTest', '1'],
                [
                  {
                    id: '1',
                    first_name: 'UpdatedUser',
                    last_name: 'UpdatedTest',
                    email: 'test100@example.com',
                    logins: 1,
                    balance: 12.240000000000002,
                    about: 'Lorem ipsum Dolore labore incididunt enim.',
                    created_at: TEST_TIMESTAMP,
                    updated_at: TEST_TIMESTAMP,
                    phone: null,
                  },
                ]
              );
            });
        });
      });

      it('with update query', async function () {
        if (isMariaDB(knex)) {
          // MariaDB does not support CTEs (WITH) in UPDATE statements.
          return this.skip();
        }
        await knex
          .with('withClause', function () {
            this.select('last_name')
              .from('accounts')
              .where('email', '=', 'test1@example.com');
          })
          .update({ last_name: 'olivier' })
          .where('last_name', '=', 'User')
          .from('accounts');
        const results = await knex('accounts')
          .from('accounts')
          .where('email', '=', 'test1@example.com');
        expect(results[0].last_name).to.equal('olivier');
      });

      it('should allow explicit from', async function () {
        if (!isPostgreSQL(knex)) {
          return this.skip();
        }

        await knex('accounts')
          .update({ last_name: 'olivier' })
          .with('withClause', function () {
            this.select('id', 'last_name')
              .from('accounts')
              .where('email', '=', 'test1@example.com');
          })
          .updateFrom('withClause')
          .where('withClause.id', '=', knex.ref('accounts.id'))
          .testSql(function (tester) {
            tester(
              'pg',
              'with "withClause" as (select "id", "last_name" from "accounts" where "email" = ?) update "accounts" set "last_name" = ? from "withClause" where "withClause"."id" = "accounts"."id"',
              ['test1@example.com', 'olivier'],
              1
            );
          });
      });

      it('should escaped json objects when update value #5059', async function () {
        await knex.schema.dropTableIfExists('testing');
        await knex.schema.createTable('testing', (t) => {
          t.increments('id');
          t.string('one');
          t.integer('two');
        });
        await knex('testing')
          .update('one', { one: 123, two: 456 })
          .where('id', 1)
          .testSql(function (tester) {
            tester('mysql', 'update `testing` set `one` = ? where `id` = ?', [
              '{"one":123,"two":456}',
              1,
            ]);
            tester('pg', 'update "testing" set "one" = ? where "id" = ?', [
              '{"one":123,"two":456}',
              1,
            ]);
            tester(
              'pg-redshift',
              'update "testing" set "one" = ? where "id" = ?',
              ['{"one":123,"two":456}', 1]
            );
            tester('sqlite3', 'update `testing` set `one` = ? where `id` = ?', [
              '{"one":123,"two":456}',
              1,
            ]);
            tester('mysql', 'update `testing` set `one` = ? where `id` = ?', [
              '{"one":123,"two":456}',
              1,
            ]);
            tester(
              'mssql',
              'update [testing] set [one] = ? where [id] = ?;select @@rowcount',
              ['{"one":123,"two":456}', 1]
            );
          });
        await knex.schema.dropTable('testing');
      });

      it('handle from bindings in the right order #6376', async function () {
        if (!isPostgreSQL(knex)) {
          return this.skip();
        }

        await knex('accounts')
          .update({ last_name: knex.ref('values.last_name') })
          .updateFrom(
            knex.raw('(VALUES (?, ?), (?, ?)) as ?? (??, ??)', [
              'test1@example.com',
              'John',
              'test2@example.com',
              'Jane',
              'values',
              'email',
              'last_name',
            ])
          )
          .where(knex.raw('?', [1]), '=', 1)
          .andWhere('accounts.email', knex.ref('values.email'))
          .testSql(function (tester) {
            tester(
              'pg',
              'update "accounts" set "last_name" = "values"."last_name" from (VALUES (?, ?), (?, ?)) as "values" ("email", "last_name") where ? = ? and "accounts"."email" = "values"."email"',
              ['test1@example.com', 'John', 'test2@example.com', 'Jane', 1, 1],
              2
            );
          });
      });
    });
  });
});
