'use strict';
const { EventEmitter } = require('events');
const expect = require('chai').expect;
const sinon = require('sinon');
const knex = require('../../../knex');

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

  describe('validateConnection', () => {
    it('accepts connected idle connections with no open transaction', () => {
      expect(
        knexInstance.client.validateConnection({
          connected: true,
          inTransaction: false,
          state: { name: 'LoggedIn' },
        })
      ).to.equal(true);
      expect(
        knexInstance.client.validateConnection({ connected: true })
      ).to.equal(true);
      // Real tedious.Connection from an external connectionPool has no synthetic `.connected` property.
      expect(
        knexInstance.client.validateConnection({
          closed: false,
          inTransaction: false,
          state: { name: 'LoggedIn' },
        })
      ).to.equal(true);
    });

    it('rejects connections still in an open transaction', () => {
      expect(
        knexInstance.client.validateConnection({
          connected: true,
          inTransaction: true,
          state: { name: 'LoggedIn' },
        })
      ).to.equal(false);
    });

    it('rejects connections with an in-progress request', () => {
      expect(
        knexInstance.client.validateConnection({
          connected: true,
          inTransaction: false,
          state: { name: 'SentClientRequest' },
        })
      ).to.equal(false);
      expect(
        knexInstance.client.validateConnection({
          connected: true,
          inTransaction: false,
          state: { name: 'SentAttention' },
        })
      ).to.equal(false);
    });

    it('rejects disconnected, closed, or missing connections', () => {
      expect(
        knexInstance.client.validateConnection({
          connected: false,
          inTransaction: false,
        })
      ).to.equal(false);
      expect(
        knexInstance.client.validateConnection({
          connected: true,
          closed: true,
          inTransaction: false,
        })
      ).to.equal(false);
      expect(knexInstance.client.validateConnection({})).to.equal(false);
      expect(knexInstance.client.validateConnection(null)).to.equal(false);
      expect(knexInstance.client.validateConnection(undefined)).to.equal(false);
    });

    it('closes an open-transaction or busy pooled connection on release and skips userValidate for same-tick waiters', async () => {
      const makeConn = (id) => {
        const conn = Object.assign(new EventEmitter(), {
          id,
          connected: true,
          closed: false,
          inTransaction: false,
          state: { name: 'LoggedIn' },
          close: sinon.spy(() => {
            if (conn.state.name === 'Final') {
              return;
            }
            conn.closed = true;
            conn.state.name = 'Final';
            process.nextTick(() => {
              conn.connected = false;
              conn.emit('end');
            });
          }),
        });
        return conn;
      };

      const first = makeConn(1);
      const second = makeConn(2);
      const third = makeConn(3);
      const userValidate = sinon.spy(() => true);
      const db = knex({
        client: 'mssql',
        connection: {},
        pool: { min: 0, max: 1, validate: userValidate },
      });
      const acquireRaw = sinon.stub(db.client, 'acquireRawConnection');
      acquireRaw.onCall(0).resolves(first);
      acquireRaw.onCall(1).resolves(second);
      acquireRaw.onCall(2).resolves(third);

      try {
        const conn1 = await db.client.acquireConnection();
        expect(conn1).to.equal(first);
        userValidate.resetHistory();

        // Queue a pending acquire on the same tick before releasing dirty conn1.
        const pendingConn2 = db.client.acquireConnection();
        conn1.inTransaction = true;
        await db.client.releaseConnection(conn1);

        expect(first.close.callCount).to.equal(1);
        expect(first.closed).to.equal(true);
        expect(first.connected).to.equal(false);
        expect(first.__knex__disposed).to.equal(
          'Connection has an open transaction.'
        );

        const conn2 = await pendingConn2;
        expect(conn2).to.equal(second);
        expect(conn2.inTransaction).to.equal(false);
        expect(first.close.callCount).to.equal(1);
        expect(userValidate.calledWith(first)).to.equal(false);

        // Busy non-transactional connection is also closed on release and replaced.
        userValidate.resetHistory();
        const pendingConn3 = db.client.acquireConnection();
        conn2.state.name = 'SentClientRequest';
        await db.client.releaseConnection(conn2);
        expect(second.close.callCount).to.equal(1);
        expect(second.closed).to.equal(true);
        expect(second.__knex__disposed).to.equal(
          'Connection is in state SentClientRequest.'
        );

        const conn3 = await pendingConn3;
        try {
          expect(conn3).to.equal(third);
          expect(userValidate.calledWith(second)).to.equal(false);
        } finally {
          await db.client.releaseConnection(conn3);
        }
        expect(third.close.callCount).to.equal(0);

        // External/unpooled connections are never closed or mutated by releaseConnection.
        const external = makeConn(99);
        external.inTransaction = true;
        await db.client.releaseConnection(external);
        expect(external.close.callCount).to.equal(0);
        expect(external.closed).to.equal(false);
        expect(external.connected).to.equal(true);
        expect(external.__knex__disposed).to.equal(undefined);
      } finally {
        await db.destroy();
      }
    });

    it('preserves a pre-existing __knex__disposed across releaseConnection and end', async () => {
      class FakeTediousConnection extends EventEmitter {
        constructor() {
          super();
          this.closed = false;
          this.inTransaction = false;
          this.state = { name: 'LoggedIn' };
        }
        connect(cb) {
          process.nextTick(() => cb(null));
        }
        close() {
          if (this.state.name === 'Final') {
            return;
          }
          this.closed = true;
          this.state.name = 'Final';
          process.nextTick(() => this.emit('end'));
        }
      }

      const db = knex({
        client: 'mssql',
        connection: {},
        pool: { min: 0, max: 1 },
      });
      sinon.stub(db.client, '_driver').returns({
        Connection: FakeTediousConnection,
      });

      try {
        const conn = await db.client.acquireConnection();
        const timeoutErr = new Error('Defined query timeout exceeded');
        conn.__knex__disposed = timeoutErr;
        conn.state.name = 'SentClientRequest';

        await db.client.releaseConnection(conn);
        // Wait for process.nextTick(() => this.emit('end')) from acquireRawConnection's listener.
        await new Promise((resolve) => setImmediate(resolve));

        expect(conn.closed).to.equal(true);
        expect(conn.connected).to.equal(false);
        expect(conn.__knex__disposed).to.equal(timeoutErr);
      } finally {
        await db.destroy();
      }
    });

    it('preserves healthy external-pool connections and marks dirty ones disposed and closed before releasing to a TarnPoolLike custom pool', async () => {
      // Real external-pool tedious.Connection instances do not define Knex's synthetic `.connected` property.
      const makeConn = (id) => {
        const conn = Object.assign(new EventEmitter(), {
          id,
          closed: false,
          inTransaction: false,
          state: { name: 'LoggedIn' },
          close: sinon.spy(() => {
            conn.closed = true;
            conn.state.name = 'Final';
          }),
        });
        return conn;
      };

      const owned = makeConn(1);
      const external = makeConn(2);
      let stateSeenInPoolRelease = null;

      // Custom TarnPoolLike without Tarn's internal `.used` array.
      const customPool = {
        acquire: () => ({ promise: Promise.resolve(owned) }),
        release: sinon.spy((conn) => {
          if (conn === owned) {
            stateSeenInPoolRelease = {
              connected: conn.connected,
              closed: conn.closed,
              disposed: conn.__knex__disposed,
            };
            return true;
          }
          return false;
        }),
        destroy: sinon.spy(() => Promise.resolve()),
        numFree: () => 0,
        numUsed: () => 0,
        numPendingAcquires: () => 0,
      };

      const db = knex({
        client: 'mssql',
        connectionPool: customPool,
      });

      try {
        // Releasing a healthy external-pool connection leaves it open and undisposed.
        const healthyConn = await db.client.acquireConnection();
        expect(healthyConn).to.equal(owned);
        await db.client.releaseConnection(healthyConn);
        expect(owned.close.callCount).to.equal(0);
        expect(owned.closed).to.equal(false);
        expect(owned.__knex__disposed).to.equal(undefined);

        // Acquiring through one client and releasing through a sibling client sharing the pool still tracks ownership.
        const siblingDb = knex({
          client: 'mssql',
          connectionPool: customPool,
        });
        const dirtyConn = await db.client.acquireConnection();
        dirtyConn.inTransaction = true;
        await siblingDb.client.releaseConnection(dirtyConn);

        expect(stateSeenInPoolRelease).to.deep.equal({
          connected: false,
          closed: true,
          disposed: 'Connection has an open transaction.',
        });
        expect(owned.close.callCount).to.equal(1);

        // External dirty connection is not mutated or closed.
        external.inTransaction = true;
        await db.client.releaseConnection(external);
        expect(external.close.callCount).to.equal(0);
        expect(external.connected).to.equal(undefined);
        expect(external.closed).to.equal(false);
        expect(external.__knex__disposed).to.equal(undefined);
      } finally {
        await db.destroy();
      }
    });

    it('still releases the pool slot and destroys cleanly if connection.close() throws synchronously leaving Final state with closed=false', async () => {
      const first = Object.assign(new EventEmitter(), {
        id: 1,
        connected: true,
        closed: false,
        inTransaction: false,
        state: { name: 'LoggedIn' },
        close: sinon.spy(() => {
          if (first.state.name === 'Final') {
            return;
          }
          // Simulates Tedious transitioning to Final before request.callback throws synchronously
          first.state.name = 'Final';
          throw new Error('unhandled stream error');
        }),
      });
      const second = Object.assign(new EventEmitter(), {
        id: 2,
        connected: true,
        closed: false,
        inTransaction: false,
        state: { name: 'LoggedIn' },
        close: sinon.spy(() => {
          if (second.state.name === 'Final') {
            return;
          }
          // Also verify non-Error throws do not skip super.releaseConnection
          second.state.name = 'Final';
          throw null;
        }),
      });
      const third = Object.assign(new EventEmitter(), {
        id: 3,
        connected: true,
        closed: false,
        inTransaction: false,
        state: { name: 'LoggedIn' },
        close: sinon.spy(() => {
          third.closed = true;
          third.state.name = 'Final';
          process.nextTick(() => {
            third.connected = false;
            third.emit('end');
          });
        }),
      });

      const db = knex({
        client: 'mssql',
        connection: {},
        pool: { min: 0, max: 1, destroyTimeoutMillis: 100 },
      });
      const destroyFail = sinon.spy();
      db.client.pool.on('destroyFail', destroyFail);
      const acquireRaw = sinon.stub(db.client, 'acquireRawConnection');
      acquireRaw.onCall(0).resolves(first);
      acquireRaw.onCall(1).resolves(second);
      acquireRaw.onCall(2).resolves(third);

      try {
        const conn1 = await db.client.acquireConnection();
        conn1.state.name = 'SentClientRequest';
        await db.client.releaseConnection(conn1);
        expect(first.close.callCount).to.equal(1);
        expect(first.closed).to.equal(false);
        expect(first.state.name).to.equal('Final');

        // Pool slot was not leaked (max: 1), and destroyRawConnection resolves immediately on Final.
        const conn2 = await db.client.acquireConnection();
        expect(conn2).to.equal(second);
        conn2.state.name = 'SentClientRequest';
        await db.client.releaseConnection(conn2);
        expect(second.close.callCount).to.equal(1);

        // Already in Final state with closed=false does not call close() again and labels state accurately.
        const conn3 = await db.client.acquireConnection();
        expect(conn3).to.equal(third);
        conn3.state.name = 'Final';
        await db.client.releaseConnection(conn3);
        expect(third.close.callCount).to.equal(0);
        expect(third.__knex__disposed).to.equal(
          'Connection is in state Final.'
        );
      } finally {
        await db.destroy();
      }
      expect(destroyFail.callCount).to.equal(0);
      expect(first.close.callCount).to.equal(1);
      expect(second.close.callCount).to.equal(1);
    });
  });
});
