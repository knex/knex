const chai = require('chai');
chai.use(require('chai-as-promised'));
const expect = chai.expect;
const sinon = require('sinon');
const {
  isSQLite,
  isPostgreSQL,
  isMysql,
  isBetterSQLite3,
  isOracle,
  isCockroachDB,
} = require('../../util/db-helpers');
const { getAllDbs, getKnexForDb } = require('../util/knex-instance-provider');

describe('Schema', () => {
  describe('alter nullable', () => {
    getAllDbs().forEach((db) => {
      describe(db, () => {
        let knex;

        before(function () {
          sinon.stub(Math, 'random').returns(0.1);
          knex = getKnexForDb(db);
        });

        after(() => {
          sinon.restore();
          return knex.destroy();
        });

        beforeEach(async () => {
          await knex.schema.createTable('primary_table', (table) => {
            table.integer('id_nullable').nullable();
            table.integer('id_not_nullable').notNull();
          });
        });

        afterEach(async () => {
          await knex.schema.dropTable('primary_table');
        });

        describe('setNullable', () => {
          it('should generate correct SQL for set nullable operation', async () => {
            const builder = knex.schema.table('primary_table', (table) => {
              table.setNullable('id_not_nullable');
            });
            const queries = await builder.generateDdlCommands();

            if (isSQLite(knex)) {
              expect(queries.sql).to.eql([
                'CREATE TABLE `_knex_temp_alter111` (`id_nullable` integer NULL, `id_not_nullable` integer)',
                'INSERT INTO "_knex_temp_alter111" SELECT * FROM "primary_table";',
                'DROP TABLE "primary_table"',
                'ALTER TABLE "_knex_temp_alter111" RENAME TO "primary_table"',
              ]);
            }

            if (isPostgreSQL(knex)) {
              expect(queries.sql).to.eql([
                {
                  bindings: [],
                  sql: 'alter table "primary_table" alter column "id_not_nullable" drop not null',
                },
              ]);
            }
          });

          it('sets column to be nullable', async () => {
            await knex.schema.table('primary_table', (table) => {
              table.setNullable('id_not_nullable');
            });

            await knex('primary_table').insert({
              id_nullable: null,
              id_not_nullable: null,
            });
          });

          it('should throw error if alter a not nullable column with primary key #4401', async function () {
            if (!(isPostgreSQL(knex) || isCockroachDB(knex))) {
              this.skip();
            }
            await knex.schema.dropTableIfExists('primary_table_null');
            await knex.schema.createTable('primary_table_null', (table) => {
              table.integer('id_not_nullable_primary').notNullable().primary();
            });
            let error;
            try {
              await knex.schema.table('primary_table_null', (table) => {
                table.integer('id_not_nullable_primary').alter();
              });
            } catch (e) {
              error = e;
            }
            if (isCockroachDB(knex)) {
              // TODO: related comment in issue https://github.com/cockroachdb/cockroach/issues/49329#issuecomment-1022120446
              expect(error.message).to.eq(
                'alter table "primary_table_null" alter column "id_not_nullable_primary" drop not null - column "id_not_nullable_primary" is in a primary index'
              );
            } else {
              expect(error.message).to.eq(
                'alter table "primary_table_null" alter column "id_not_nullable_primary" drop not null - column "id_not_nullable_primary" is in a primary key'
              );
            }
          });

          it('should not throw error if alter a not nullable column with primary key with alterNullable is false #4401', async function () {
            // TODO: related issue for cockroach https://github.com/cockroachdb/cockroach/issues/47636
            if (!(isPostgreSQL(knex) || isCockroachDB(knex))) {
              this.skip();
            }
            // With CoackroachDb we don't alter type (not supported).
            const alterType = isPostgreSQL(knex);
            await knex.schema.dropTableIfExists('primary_table_null');
            await knex.schema.createTable('primary_table_null', (table) => {
              table.integer('id_not_nullable_primary').notNullable().primary();
            });
            // This alter doesn't throw any error now.
            await knex.schema.table('primary_table_null', (table) => {
              table
                .integer('id_not_nullable_primary')
                .alter({ alterNullable: false, alterType: alterType });
            });
          });
        });

        describe('dropNullable', () => {
          it('sets column to be not nullable', async () => {
            await knex.schema.table('primary_table', (table) => {
              table.dropNullable('id_nullable');
            });

            let errorMessage;
            if (isPostgreSQL(knex)) {
              errorMessage = 'violates not-null constraint';
            } else if (isMysql(knex)) {
              errorMessage = 'cannot be null';
            } else if (isOracle(knex)) {
              errorMessage = 'ORA-01400: cannot insert NULL into';
            } else if (isBetterSQLite3(knex)) {
              errorMessage =
                'insert into `primary_table` (`id_not_nullable`, `id_nullable`) values (1, NULL) - NOT NULL constraint failed: primary_table.id_nullable';
            } else if (isSQLite(knex)) {
              errorMessage =
                'insert into `primary_table` (`id_not_nullable`, `id_nullable`) values (1, NULL) - SQLITE_CONSTRAINT: NOT NULL constraint failed: primary_table.id_nullable';
            }

            await expect(
              knex('primary_table').insert({
                id_nullable: null,
                id_not_nullable: 1,
              })
            ).to.eventually.be.rejectedWith(errorMessage);
          });
        });

        for (const type of ['text', 'longtext']) {
          it(`keeps ${type} and its charset when changing nullability #4900`, async function () {
            if (!isMysql(knex)) return this.skip();

            await knex.raw(`
              ALTER TABLE primary_table
                DEFAULT CHARACTER SET utf8mb4,
                ADD body ${type} CHARACTER SET latin1 COLLATE latin1_bin NOT NULL
            `);
            const body = 'é'.repeat(40000);
            await knex('primary_table').insert({ id_not_nullable: 1, body });

            for (const method of ['setNullable', 'dropNullable']) {
              await knex.schema.alterTable('primary_table', (table) => {
                table[method]('body');
              });

              const column = await knex('primary_table').columnInfo('body');
              expect(column.type).to.equal(type);
              expect(column.nullable).to.equal(method === 'setNullable');

              const row = await knex('primary_table').first(
                'body',
                knex.raw('collation(body) as collation')
              );
              expect(row).to.eql({ body, collation: 'latin1_bin' });
            }
          });
        }

        describe('non-default schema #6024', () => {
          it('respects the schema when altering nullability', async function () {
            if (!isPostgreSQL(knex)) {
              return this.skip();
            }

            const schemaName = 'test_nullable_schema';
            await knex.schema.dropSchemaIfExists(schemaName, true);
            await knex.schema.createSchema(schemaName);

            try {
              await knex.schema
                .withSchema(schemaName)
                .createTable('schema_table', (table) => {
                  table.integer('id_not_nullable').notNull();
                });

              await knex.schema
                .withSchema(schemaName)
                .table('schema_table', (table) => {
                  table.setNullable('id_not_nullable');
                });

              // Without the schema-aware columnInfo lookup the column would
              // still be NOT NULL and this insert would be rejected.
              await knex('schema_table')
                .withSchema(schemaName)
                .insert({ id_not_nullable: null });
            } finally {
              await knex.schema.dropSchemaIfExists(schemaName, true);
            }
          });
        });
      });
    });
  });
});
