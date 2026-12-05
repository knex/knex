'use strict';

const chai = require('chai');
chai.use(require('chai-as-promised'));
const expect = chai.expect;
const { getAllDbs, getKnexForDb } = require('../util/knex-instance-provider');
const logger = require('../../integration/logger');
const {
  isMssql,
  isMysql,
  isOracle,
  isPostgreSQL,
} = require('../../util/db-helpers');

describe('Schema', () => {
  describe('quotes in schema literals', () => {
    getAllDbs().forEach((db) => {
      describe(db, () => {
        let knex;
        const sentinel = 'escaping_sentinel';
        const enumTable = 'escaping_enum';
        const enumType = 'escaping_enum"type';
        const quotedTable = "escaping_it's";
        const quotedView = "escaping_it's_view";

        const dropTestObjects = async () => {
          await knex.schema.dropView(quotedView).catch(() => {});
          await knex.schema.dropTable(quotedTable).catch(() => {});
          await knex.schema.dropTableIfExists(enumTable);
          await knex.schema.dropTableIfExists(sentinel);
          if (isPostgreSQL(knex)) {
            await knex.raw('DROP TYPE IF EXISTS ??', [enumType]);
          }
        };

        before(() => {
          knex = logger(getKnexForDb(db));
        });

        beforeEach(async () => {
          await dropTestObjects();
          await knex.schema.createTable(sentinel, (table) => {
            table.integer('id');
          });
        });

        afterEach(dropTestObjects);

        after(() => {
          return knex.destroy();
        });

        it('stores enum values that contain a quote or a backslash', async () => {
          await knex.schema.createTable(enumTable, (table) => {
            table.enu('value', ["it's", 'back\\slash']);
          });
          await knex(enumTable).insert([
            { value: "it's" },
            { value: 'back\\slash' },
          ]);

          const rows = await knex(enumTable).select('value');
          expect(rows.map((row) => row.value).sort()).to.deep.equal([
            'back\\slash',
            "it's",
          ]);
        });

        it('keeps the enum check when a value tries to end the literal', async function () {
          if (isMssql(knex) || isMysql(knex)) {
            return this.skip();
          }
          await knex.schema.createTable(enumTable, (table) => {
            table.enu('value', ["x') or 1=1 or ('"]);
          });

          await expect(
            knex(enumTable).insert({ value: 'other' })
          ).to.be.eventually.rejectedWith(/check constraint/i);
        });

        it('keeps quoted enum values intact with NO_BACKSLASH_ESCAPES', async function () {
          if (!isMysql(knex)) {
            return this.skip();
          }
          const noBackslashEscapes = logger(
            getKnexForDb(db, {
              pool: {
                afterCreate: (connection, callback) => {
                  connection.query(
                    "SET sql_mode = 'TRADITIONAL,NO_BACKSLASH_ESCAPES'",
                    (error) => callback(error, connection)
                  );
                },
              },
            })
          );
          try {
            await noBackslashEscapes.schema.createTable(enumTable, (table) => {
              table.enu('value', ["x', 'y"]);
            });
            await expect(
              noBackslashEscapes.raw("insert into ?? (value) values ('y')", [
                enumTable,
              ])
            ).to.be.eventually.rejectedWith(/truncated/i);
            await noBackslashEscapes.raw(
              "insert into ?? (value) values ('x'', ''y')",
              [enumTable]
            );

            const rows = await noBackslashEscapes(enumTable).select('value');
            expect(rows.map((row) => row.value)).to.deep.equal(["x', 'y"]);
          } finally {
            await noBackslashEscapes.destroy();
          }
        });

        it('stores native enum values and type names that contain quotes', async function () {
          if (!isPostgreSQL(knex)) {
            return this.skip();
          }
          await knex.schema.createTable(enumTable, (table) => {
            table.enu('value', ["it's", 'back\\slash'], {
              useNative: true,
              enumName: enumType,
            });
          });
          await knex(enumTable).insert([
            { value: "it's" },
            { value: 'back\\slash' },
          ]);

          const rows = await knex(enumTable).select('value');
          expect(rows.map((row) => row.value).sort()).to.deep.equal([
            'back\\slash',
            "it's",
          ]);
        });

        it('does not run SQL hidden in an enum value', async function () {
          if (!isPostgreSQL(knex)) {
            return this.skip();
          }
          await knex.schema.createTable(enumTable, (table) => {
            table.enu('value', [`x'))); drop table "${sentinel}"; --`]);
          });

          expect(await knex.schema.hasTable(sentinel)).to.equal(true);
        });

        it('creates and drops tables and views whose names contain a quote', async () => {
          await knex.schema.createTableIfNotExists(quotedTable, (table) => {
            table.integer('id');
          });
          await knex.schema.createTableIfNotExists(quotedTable, (table) => {
            table.integer('id');
          });
          expect(await knex.schema.hasTable(quotedTable)).to.equal(true);

          await knex.schema.createView(quotedView, (view) => {
            view.as(knex(quotedTable).select('id'));
          });
          await knex.schema.dropViewIfExists(quotedView);
          await expect(
            knex(quotedView).select('id')
          ).to.be.eventually.rejectedWith(
            /does not exist|doesn't exist|no such table|invalid object name/i
          );
          await knex.schema.dropTableIfExists(quotedTable);

          expect(await knex.schema.hasTable(quotedTable)).to.equal(false);
          expect(await knex.schema.hasTable(sentinel)).to.equal(true);
        });

        it('does not run SQL hidden in a dropped table name', async function () {
          if (!isMssql(knex)) {
            return this.skip();
          }
          await knex.schema.dropTableIfExists(
            `x', 'U') is null drop table ${sentinel}--`
          );

          expect(await knex.schema.hasTable(sentinel)).to.equal(true);
        });

        it('does not run PL/SQL hidden in a refreshed view name', async function () {
          if (!isOracle(knex)) {
            return this.skip();
          }
          await knex.schema
            .refreshMaterializedView(
              `x'); exception when others then execute immediate 'drop table "${sentinel}"'; end; --`
            )
            .catch((error) => expect(error.message).to.match(/ORA-/));

          expect(await knex.schema.hasTable(sentinel)).to.equal(true);
        });
      });
    });
  });
});
