'use strict';
const expect = require('chai').expect;
const EventEmitter = require('events').EventEmitter;
const knex = require('../../../knex');

class FakeRequest extends EventEmitter {
  constructor(sql) {
    super();
    this.sql = sql;
  }

  addParameter() {}
}

class FakeConnection extends EventEmitter {
  constructor() {
    super();
    this.state = { name: 'LoggedIn' };
    this.executed = [];
  }

  execSql(request) {
    this.executed.push(request);
    this.state.name = 'SendingRequest';
  }

  executedSql() {
    return this.executed.map((request) => request.sql);
  }

  complete() {
    this.state.name = 'LoggedIn';
    this.executed[this.executed.length - 1].emit('requestCompleted');
  }
}

const fakeDriver = { Request: FakeRequest };

function makeClient() {
  const client = knex({
    client: 'mssql',
    connection: {
      port: 1433,
      host: '127.0.0.1',
      password: 'yourStrong(!)Password',
      user: 'sa',
    },
  }).client;

  client._driver = () => fakeDriver;

  return client;
}

function makeQuery(sql) {
  return { sql, bindings: [] };
}

function nextTick() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }

  return null;
}

describe('MSSQL unit tests', () => {
  const knexInstance = knex({
    client: 'mssql',
    connection: {
      port: 1433,
      host: '127.0.0.1',
      password: 'yourStrong(!)Password',
      user: 'sa',
    },
  });

  it('should escape statements with [] correctly', async () => {
    const sql = knexInstance('projects')
      .where('id] = 1 UNION SELECT 1, @@version -- --', 1)
      .toSQL();
    expect(sql.sql).to.equal(
      'select * from [projects] where [id = 1 UNION SELECT 1, @@version -- --] = ?'
    );
  });

  it('should escape statements with "" correctly', async () => {
    const sql = knexInstance('projects')
      .where('id]" = 1 UNION SELECT 1, @@version -- --', 1)
      .toSQL();
    expect(sql.sql).to.equal(
      'select * from [projects] where [id" = 1 UNION SELECT 1, @@version -- --] = ?'
    );
  });

  it("should escape statements with ' correctly", async () => {
    const sql = knexInstance('projects')
      .where("id]' = 1 UNION SELECT 1, @@version -- --", 1)
      .toSQL();
    expect(sql.sql).to.equal(
      "select * from [projects] where [id' = 1 UNION SELECT 1, @@version -- --] = ?"
    );
  });

  it('should not convert escaped "?" -marks in raw SQL to native parameter bindings', async () => {
    const sql = knexInstance('projects')
      .whereRaw(`notes = 'Testing question marks\\?\\?'`)
      .toSQL()
      .toNative();
    expect(sql.sql).to.equal(
      `select * from [projects] where notes = 'Testing question marks??'`
    );
  });

  it('should convert "?" -marks in raw SQL to native parameter binding', async () => {
    const sql = knexInstance('projects')
      .whereRaw(`notes = 'Testing question marks??'`)
      .toSQL()
      .toNative();
    expect(sql.sql).to.equal(
      "select * from [projects] where notes = 'Testing question marks@p0@p1'"
    );
  });

  it('passes a tedious TokenCredential through for token-credential auth', async () => {
    class FakeTokenCredential {
      getToken() {
        return Promise.resolve(null);
      }
    }
    const credential = new FakeTokenCredential();
    const client = knex({
      client: 'mssql',
      connection: {
        server: '127.0.0.1',
        database: 'mydb',
        type: 'token-credential',
        credential,
      },
    }).client;

    const cfg = client._generateConnection();
    expect(cfg.authentication.type).to.equal('token-credential');
    // The credential must be preserved by reference (not deep-cloned), so a
    // live self-refreshing credential keeps working.
    expect(cfg.authentication.options.credential).to.equal(credential);
    expect(await cfg.authentication.options.credential.getToken()).to.equal(
      null
    );
  });

  it('instructs users to install tedious when the driver is missing', () => {
    expect(knexInstance.client._packageName).to.equal('tedious');
  });

  describe('queued requests', () => {
    it('runs a queued request on the connection it was created for', async () => {
      const clientA = makeClient();
      const clientB = makeClient();
      const connectionA = new FakeConnection();
      const connectionB = new FakeConnection();

      const firstOnA = clientA._query(connectionA, makeQuery('select 1'));
      // A is busy now, so this one waits on A's queue.
      const queuedOnA = clientA._query(connectionA, makeQuery('select 2'));
      expect(connectionA.executedSql()).to.deep.equal(['select 1']);

      const doneOnB = clientB._query(connectionB, makeQuery('select 3'));
      expect(connectionB.executedSql()).to.deep.equal(['select 3']);

      // Finishing on B must not chomp A's queued request onto B.
      connectionB.complete();
      await doneOnB;
      await nextTick();
      expect(connectionB.executedSql()).to.deep.equal(['select 3']);
      expect(connectionA.executedSql()).to.deep.equal(['select 1']);

      // A's queued request runs on A once A is free again.
      connectionA.complete();
      await firstOnA;
      await nextTick();
      expect(connectionA.executedSql()).to.deep.equal(['select 1', 'select 2']);

      connectionA.complete();
      await queuedOnA;
    });

    it('rejects queued requests when the connection ends', async () => {
      const client = makeClient();
      const connection = new FakeConnection();

      const first = client._query(connection, makeQuery('select 1'));
      const queued = client._query(connection, makeQuery('select 2'));

      // Same order as acquireRawConnection: the disposal reason is recorded
      // first, then the end event reaches the queued request.
      connection.__knex__disposed = 'Connection to server was terminated.';
      connection.emit('end');

      const error = await rejectionOf(queued);
      expect(error).to.be.instanceOf(Error);
      expect(error.message).to.equal('Connection to server was terminated.');

      // The rejected request must not be executed later.
      connection.state.name = 'LoggedIn';
      client._chomp(connection);
      expect(connection.executedSql()).to.deep.equal(['select 1']);

      connection.executed[0].emit('error', new Error('Connection lost'));
      await rejectionOf(first);
    });

    it('rejects queued requests when the connection errors', async () => {
      const client = makeClient();
      const connection = new FakeConnection();

      const first = client._query(connection, makeQuery('select 1'));
      const queued = client._query(connection, makeQuery('select 2'));

      connection.emit('error', new Error('socket hang up'));

      const error = await rejectionOf(queued);
      expect(error).to.be.instanceOf(Error);
      expect(error.message).to.equal('socket hang up');

      connection.state.name = 'LoggedIn';
      client._chomp(connection);
      expect(connection.executedSql()).to.deep.equal(['select 1']);

      connection.executed[0].emit('error', new Error('Connection lost'));
      await rejectionOf(first);
    });
  });
});
