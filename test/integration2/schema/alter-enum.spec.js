const { expect } = require('chai');
const { Db, withDbs } = require('../util/knex-instance-provider');

withDbs([Db.SQLite, Db.BetterSqlite3], (knex, db) => {
  describe(`alter enum on ${db}`, () => {
    afterEach(() => knex.schema.dropTableIfExists('enum_events'));
    after(() => knex.destroy());

    it('replaces the enum check and keeps existing rows across alters', async () => {
      await knex.schema.createTable('enum_events', (table) => {
        table.enu('action', ['start', 'stop']);
      });
      await knex('enum_events').insert({ action: 'start' });

      for (const value of ['pause', 'resume']) {
        await knex.schema.alterTable('enum_events', (table) => {
          table.enum('action', ['start', value]).alter();
        });
      }

      expect(await knex('enum_events').pluck('action')).to.deep.equal([
        'start',
      ]);
      await knex('enum_events').insert({ action: 'resume' });
      await expect(
        knex('enum_events').insert({ action: 'stop' })
      ).to.be.rejectedWith(/CHECK constraint failed/i);
    });

    it('emits a single check with the updated values', async () => {
      await knex.schema.createTable('enum_events', (table) => {
        table.enum('action', ['start', 'stop']);
      });
      const { sql } = await knex.schema
        .alterTable('enum_events', (table) => {
          table.enu('action', ['start', 'pause']).alter();
        })
        .generateDdlCommands();

      expect(sql[0].match(/\bcheck\b/gi)).to.have.length(1);
      expect(sql[0]).to.include("'pause'").and.not.include("'stop'");
    });

    it('keeps a named membership check on the same column', async () => {
      await knex.raw(
        "CREATE TABLE enum_events (`action` text CONSTRAINT allowed CHECK (`action` IN ('start', 'stop')))"
      );
      await knex.schema.alterTable('enum_events', (table) => {
        table.enu('action', ['start', 'pause']).alter();
      });

      await knex('enum_events').insert({ action: 'start' });
      await expect(
        knex('enum_events').insert({ action: 'pause' })
      ).to.be.rejectedWith(/allowed/i);
    });

    it('keeps an unrelated column check when adding an enum', async () => {
      await knex.raw(
        'CREATE TABLE enum_events (`action` text CHECK (length(`action`) > 2))'
      );
      await knex.schema.alterTable('enum_events', (table) => {
        table.enu('action', ['go', 'stop']).alter();
      });

      await knex('enum_events').insert({ action: 'stop' });
      await expect(
        knex('enum_events').insert({ action: 'go' })
      ).to.be.rejectedWith(/CHECK constraint failed/i);
    });
  });
});
