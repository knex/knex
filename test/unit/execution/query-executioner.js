const { expect } = require('chai');
const debug = require('debug');
const sinon = require('sinon');
const Client = require('../../../lib/client');
const {
  enrichQueryObject,
} = require('../../../lib/execution/internal/query-executioner');

describe('query-executioner', () => {
  const client = new Client({ client: 'generic' });
  const connection = { __knexUid: 'uid1', __knexTxId: 'trx1' };
  let originalNamespaces;

  beforeEach(() => {
    originalNamespaces = debug.namespaces;
  });

  afterEach(() => {
    sinon.restore();
    debug.enable(originalNamespaces);
  });

  it('skips escaping percent signs when knex:query debug is disabled', () => {
    debug.disable();
    const sql = "select * from users where name like '%foo%'";
    const replaceAllSpy = sinon.spy(String.prototype, 'replaceAll');

    const result = enrichQueryObject(connection, { sql, bindings: [] }, client);
    replaceAllSpy.restore();

    expect(result.sql).to.equal(sql);
    expect(replaceAllSpy.called).to.be.false;
  });

  it('throws on non-string sql regardless of knex:query debug state', () => {
    const query = () =>
      enrichQueryObject(
        connection,
        { sql: Buffer.from('select 1'), bindings: [] },
        client
      );

    debug.disable();
    expect(query).to.throw(TypeError);

    sinon.stub(debug, 'log');
    debug.enable('knex:query');
    expect(query).to.throw(TypeError);
  });

  it('escapes percent signs and logs when knex:query is enabled dynamically', () => {
    const logStub = sinon.stub(debug, 'log');
    debug.enable('knex:query');

    enrichQueryObject(
      connection,
      { sql: "select '%O' from users", bindings: [] },
      client
    );

    expect(logStub.calledOnce).to.be.true;
    expect(logStub.firstCall.args[0]).to.include("select '%O' from users");
    expect(logStub.firstCall.args[1]).to.equal('trx1');
  });

  it('logs bindings when knex:bindings is enabled dynamically', () => {
    const logStub = sinon.stub(debug, 'log');
    debug.enable('knex:bindings');

    enrichQueryObject(
      connection,
      { sql: 'select ? from users', bindings: [42] },
      client
    );

    expect(logStub.calledOnce).to.be.true;
    expect(logStub.firstCall.args[0]).to.match(/knex:bindings.*42/);
    expect(logStub.firstCall.args[1]).to.equal('trx1');
  });
});
