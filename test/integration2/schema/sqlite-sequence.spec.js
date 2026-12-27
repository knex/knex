const { expect } = require('chai');
const { Db, withDbs } = require('../util/knex-instance-provider');

withDbs([Db.SQLite, Db.BetterSqlite3], (knex, db) => {
  describe(`${db} AUTOINCREMENT during table rebuilds`, () => {
    const tableName = 'SequenceTest';

    beforeEach(async () => {
      await knex.schema.createTable(tableName, (table) => {
        table.increments('id');
        table.string('label');
        table.integer('obsolete');
      });
    });

    afterEach(() => knex.schema.dropTable(tableName));
    after(() => knex.destroy());

    it('does not reuse a deleted id after dropping a column', async () => {
      await knex(tableName).insert([{ label: 'one' }, { label: 'two' }]);
      await knex(tableName).where('id', 2).del();

      await knex.schema.alterTable(tableName.toLowerCase(), (table) => {
        table.dropColumn('obsolete');
      });
      await knex(tableName).insert({ label: 'three' });

      expect(await knex(tableName).orderBy('id').pluck('id')).to.eql([1, 3]);
    });

    it('keeps a 64-bit sequence when altering an empty table', async () => {
      await knex(tableName).insert({ id: '9007199254740993' });
      await knex(tableName).del();

      await knex.schema.alterTable(tableName, (table) => {
        table.text('label').alter();
      });
      await knex(tableName).insert({ label: 'next' });

      const row = await knex(tableName).first(
        knex.raw('cast(id as text) as id')
      );
      expect(row.id).to.equal('9007199254740994');
    });

    it('keeps the higher id when a row was updated above the sequence', async () => {
      await knex(tableName).insert({ label: 'one' });
      await knex(tableName).update({ id: 10 });
      await knex.schema.alterTable(tableName, (table) => {
        table.dropColumn('obsolete');
      });

      const sequence = await knex('sqlite_sequence')
        .where('name', tableName)
        .first('seq');
      expect(sequence.seq).to.equal(10);
    });
  });
});
