const { expect } = require('chai');
const { Db, withDbs } = require('../util/knex-instance-provider');

withDbs([Db.PostgresSQL], (knex) => {
  describe('Transaction commit errors', () => {
    const table = 'commit_errors';

    beforeEach(async () => {
      await knex.schema.createTable(table, (t) => {
        t.integer('id').primary();
        t.integer('value').unique({ deferrable: 'deferred' });
      });
      await knex(table).insert([
        { id: 1, value: 1 },
        { id: 2, value: 2 },
      ]);
    });

    afterEach(() => knex.schema.dropTable(table));
    after(() => knex.destroy());

    async function expectCommitError(trx, code) {
      const [commit, execution] = await Promise.allSettled([
        trx.commit(),
        trx.executionPromise,
      ]);
      expect(execution.status).to.equal('rejected');
      expect(execution.reason.code).to.equal(code);
      expect(commit.status).to.equal('rejected');
      expect(commit.reason).to.equal(execution.reason);
    }

    it('rejects a serialization failure at commit', async () => {
      const options = { isolationLevel: 'serializable' };
      const first = await knex.transaction(options);
      const second = await knex.transaction(options);
      try {
        // Both read the same rows, then write different rows based on that snapshot.
        await first(table).select();
        await second(table).select();
        await first(table).where({ id: 1 }).update({ value: 3 });
        await second(table).where({ id: 2 }).update({ value: 4 });
        await first.commit();
        await expectCommitError(second, '40001');
      } finally {
        if (!first.isCompleted()) await first.rollback();
        if (!second.isCompleted()) await second.rollback();
      }
      expect(await knex(table).orderBy('id').pluck('value')).to.eql([3, 2]);
    });

    it('rejects a deferred constraint violation at commit', async () => {
      const trx = await knex.transaction();
      await trx(table).where({ id: 2 }).update({ value: 1 });
      await expectCommitError(trx, '23505');
    });

    it('keeps the query result separate from the transaction value', async () => {
      const trx = await knex.transaction();
      const result = await trx.commit('done');
      expect(result.response.command).to.equal('COMMIT');
      expect(await trx.executionPromise).to.equal('done');
    });
  });
});
