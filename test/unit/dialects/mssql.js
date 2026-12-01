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

  describe('per-connection request queue', () => {
    const createTransactionalDb = (onExecSql) => {
      const db = knex({ client: 'mssql' });
      const connection = Object.assign(new EventEmitter(), {
        connected: true,
        inTransaction: false,
        state: { name: 'LoggedIn' },
        beginTransaction(done) {
          this.state.name = 'SentClientRequest';
          setImmediate(() => {
            this.inTransaction = true;
            this.state.name = 'LoggedIn';
            done();
          });
        },
        saveTransaction(done) {
          this.state.name = 'SentClientRequest';
          setImmediate(() => {
            this.state.name = 'LoggedIn';
            done();
          });
        },
        commitTransaction(done) {
          if (this.state.name === 'Final') {
            this.inTransaction = false;
            done();
            return;
          }
          if (this.state.name !== 'LoggedIn') {
            done(
              new Error(
                `Requests can only be made in the LoggedIn state, not the ${this.state.name} state`
              )
            );
            return;
          }
          this.state.name = 'SentClientRequest';
          setImmediate(() => {
            this.inTransaction = false;
            this.state.name = 'LoggedIn';
            done();
          });
        },
        rollbackTransaction(done, name) {
          this.state.name = 'SentClientRequest';
          setImmediate(() => {
            if (!name) {
              this.inTransaction = false;
            }
            this.state.name = 'LoggedIn';
            done();
          });
        },
        execSql: sinon.spy((request) => onExecSql(request, connection, db)),
      });

      sinon.stub(db.client, 'acquireConnection').resolves(connection);
      sinon.stub(db.client, 'releaseConnection').resolves(undefined);

      return { db, connection };
    };

    const createFakeMssqlDb = () => {
      const executedSql = [];
      const otherConnection = Object.assign(new EventEmitter(), {
        connected: true,
        inTransaction: false,
        state: { name: 'LoggedIn' },
        execSql: sinon.spy((request) => request.emit('requestCompleted')),
      });
      const { db, connection } = createTransactionalDb(
        (request, conn, knexDb) => {
          if (request.sqlTextOrProcedure) {
            executedSql.push(request.sqlTextOrProcedure);
          }
          conn.state.name = 'SentClientRequest';
          setImmediate(() => {
            knexDb.client._chomp(otherConnection);
            conn.state.name = 'LoggedIn';
            request.emit('requestCompleted');
          });
        }
      );

      return { db, connection, otherConnection, executedSql };
    };

    it('keeps concurrent transaction queries on the transaction connection in FIFO order', async () => {
      const { db, connection, otherConnection, executedSql } =
        createFakeMssqlDb();
      try {
        await db.transaction((trx) =>
          Promise.all([
            trx.raw('SELECT 1'),
            trx.raw('SELECT 2'),
            trx.raw('SELECT 3'),
          ])
        );
        expect(connection.execSql.callCount).to.equal(3);
        expect(otherConnection.execSql.callCount).to.equal(0);
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2', 'SELECT 3']);
      } finally {
        await db.destroy();
      }
    });

    it('keeps concurrent queries inside a nested savepoint on the transaction connection', async () => {
      const { db, connection, otherConnection } = createFakeMssqlDb();
      try {
        await db.transaction((trx) =>
          trx.transaction((inner) =>
            Promise.all([inner.raw('SELECT 1'), inner.raw('SELECT 2')])
          )
        );
        expect(connection.execSql.callCount).to.equal(2);
        expect(otherConnection.execSql.callCount).to.equal(0);
      } finally {
        await db.destroy();
      }
    });

    it('drains mixed outer and nested savepoint queries sharing one connection', async () => {
      const { db, connection, otherConnection, executedSql } =
        createFakeMssqlDb();
      try {
        await db.transaction(async (trx) => {
          await trx.transaction((inner) =>
            Promise.all([
              trx.raw('SELECT 1'),
              inner.raw('SELECT 2'),
              inner.raw('SELECT 3'),
            ])
          );
        });
        expect(connection.execSql.callCount).to.equal(3);
        expect(otherConnection.execSql.callCount).to.equal(0);
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2', 'SELECT 3']);
      } finally {
        await db.destroy();
      }
    });

    it('drains a query queued behind a stream on the same transaction connection', async () => {
      const { db, connection, otherConnection, executedSql } =
        createFakeMssqlDb();
      try {
        await db.transaction(async (trx) => {
          const streamDone = new Promise((resolve, reject) => {
            const stream = trx.raw('SELECT 1').stream();
            stream.on('end', resolve);
            stream.on('error', reject);
            stream.resume();
          });
          await Promise.all([streamDone, trx.raw('SELECT 2')]);
        });
        expect(connection.execSql.callCount).to.equal(2);
        expect(otherConnection.execSql.callCount).to.equal(0);
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2']);
      } finally {
        await db.destroy();
      }
    });

    it('drains a query queued behind a failing SQL query on an open connection', async () => {
      const executedSql = [];
      const { db } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          if (request.sqlTextOrProcedure === 'SELECT 1') {
            request.userCallback(new Error('SQL syntax error'));
          }
          request.emit('requestCompleted');
        });
      });

      try {
        const results = await db.transaction((trx) =>
          Promise.allSettled([trx.raw('SELECT 1'), trx.raw('SELECT 2')])
        );
        expect(results[0].status).to.equal('rejected');
        expect(results[0].reason.message).to.include('SQL syntax error');
        expect(results[1].status).to.equal('fulfilled');
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2']);
      } finally {
        await db.destroy();
      }
    });

    it('rejects queued queries on connection error with distinct cloned errors preserving code and cause', async () => {
      const socketErr = Object.assign(new Error('read ECONNRESET'), {
        code: 'ESOCKET',
      });
      const { db } = createTransactionalDb((request, conn) => {
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.__knex__disposed = socketErr;
          conn.connected = false;
          conn.state.name = 'Final';
          request.emit('error', new Error('read ECONNRESET'));
          conn.emit('error', socketErr);
        });
      });

      try {
        const results = await db.transaction((trx) =>
          Promise.allSettled([
            trx.raw('SELECT 1'),
            trx.raw('SELECT 2'),
            trx.raw('SELECT 3'),
          ])
        );
        expect(results[0].status).to.equal('rejected');
        expect(results[1].status).to.equal('rejected');
        expect(results[2].status).to.equal('rejected');
        expect(results[1].reason).to.not.equal(results[2].reason);
        expect(results[1].reason.code).to.equal('ESOCKET');
        expect(results[1].reason.cause).to.equal(socketErr);
        expect(results[2].reason.code).to.equal('ESOCKET');
        expect(results[2].reason.cause).to.equal(socketErr);
        expect(results[1].reason.message).to.include('SELECT 2');
        expect(results[1].reason.message).to.not.include('SELECT 3');
        expect(results[2].reason.message).to.include('SELECT 3');
        expect(results[2].reason.message).to.not.include('SELECT 2');

        let followUpErr;
        try {
          await db.raw('SELECT 4');
        } catch (err) {
          followUpErr = err;
        }
        expect(followUpErr).to.be.an('error');
        expect(followUpErr).to.not.equal(socketErr);
        expect(followUpErr.code).to.equal('ESOCKET');
        expect(followUpErr.cause).to.equal(socketErr);
        expect(followUpErr.message).to.include('SELECT 4');
        expect(followUpErr.message).to.not.include('SELECT 1');
        expect(followUpErr.message).to.not.include('SELECT 2');
      } finally {
        await db.destroy();
      }
    });

    it('rolls back cleanly on Promise.all SQL failure without dispatching queued queries', async () => {
      const executedSql = [];
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          request.userCallback(new Error('SQL syntax error'));
          request.emit('requestCompleted');
        });
      });

      try {
        let secondQuery;
        let txErr;
        try {
          await db.transaction((trx) => {
            const firstQuery = trx.raw('SELECT 1').then((res) => res);
            secondQuery = trx.raw('SELECT 2').then((res) => res);
            secondQuery.catch(() => undefined);
            return Promise.all([firstQuery, secondQuery]);
          });
        } catch (err) {
          txErr = err;
        }

        expect(txErr).to.be.an('error');
        expect(txErr.message).to.include('SQL syntax error');
        expect(connection.inTransaction).to.equal(false);
        expect(executedSql).to.deep.equal(['SELECT 1']);
        expect(connection.execSql.callCount).to.equal(1);

        let secondErr;
        try {
          await secondQuery;
        } catch (err) {
          secondErr = err;
        }
        expect(secondErr).to.be.an('error');
        expect(secondErr.message).to.include('SQL syntax error');
      } finally {
        await db.destroy();
      }
    });

    it('rejects a query and continues draining when execSql throws synchronously', async () => {
      const executedSql = [];
      const { db } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        if (request.sqlTextOrProcedure === 'SELECT 2') {
          throw new Error('parameter declaration failed');
        }
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          request.emit('requestCompleted');
        });
      });

      try {
        const results = await db.transaction((trx) =>
          Promise.allSettled([
            trx.raw('SELECT 1'),
            trx.raw('SELECT 2'),
            trx.raw('SELECT 3'),
          ])
        );
        expect(results[0].status).to.equal('fulfilled');
        expect(results[1].status).to.equal('rejected');
        expect(results[1].reason.message).to.include(
          'parameter declaration failed'
        );
        expect(results[2].status).to.equal('fulfilled');
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2', 'SELECT 3']);
      } finally {
        await db.destroy();
      }
    });

    it('rolls back cleanly on Promise.all when execSql throws synchronously without dispatching queued queries', async () => {
      const executedSql = [];
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        if (request.sqlTextOrProcedure === 'SELECT 2') {
          throw new Error('parameter declaration failed');
        }
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          request.emit('requestCompleted');
        });
      });

      try {
        let secondQuery;
        let firstTxErr;
        try {
          await db.transaction((trx) => {
            const first = trx.raw('SELECT 2').then((res) => res);
            secondQuery = trx.raw('SELECT 3').then((res) => res);
            secondQuery.catch(() => undefined);
            return Promise.all([first, secondQuery]);
          });
        } catch (err) {
          firstTxErr = err;
        }

        expect(firstTxErr).to.be.an('error');
        expect(firstTxErr.message).to.include('parameter declaration failed');
        expect(connection.inTransaction).to.equal(false);
        expect(executedSql).to.deep.equal(['SELECT 2']);

        let secondErr;
        try {
          await secondQuery;
        } catch (err) {
          secondErr = err;
        }
        expect(secondErr).to.be.an('error');
        expect(secondErr.message).to.include('parameter declaration failed');

        executedSql.length = 0;
        let thirdQuery;
        let txErr;
        try {
          await db.transaction((trx) => {
            const first = trx.raw('SELECT 1').then((res) => res);
            const second = trx.raw('SELECT 2').then((res) => res);
            thirdQuery = trx.raw('SELECT 3').then((res) => res);
            thirdQuery.catch(() => undefined);
            return Promise.all([first, second, thirdQuery]);
          });
        } catch (err) {
          txErr = err;
        }

        expect(txErr).to.be.an('error');
        expect(txErr.message).to.include('parameter declaration failed');
        expect(connection.inTransaction).to.equal(false);
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2']);

        let thirdErr;
        try {
          await thirdQuery;
        } catch (err) {
          thirdErr = err;
        }
        expect(thirdErr).to.be.an('error');
        expect(thirdErr.message).to.include('parameter declaration failed');
      } finally {
        await db.destroy();
      }
    });

    it('keeps queued requests waiting when execSql rejects asynchronously in LoggedIn state', async () => {
      const executedSql = [];
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        if (request.sqlTextOrProcedure === 'SELECT bad_param') {
          // Tedious catches validateParameters errors and schedules callback/requestCompleted on
          // process.nextTick without transitioning connection.state out of LoggedIn.
          process.nextTick(() => {
            request.userCallback(new Error('Validation failed for parameter'));
            request.emit('requestCompleted');
          });
          return;
        }
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          request.emit('requestCompleted');
        });
      });

      try {
        let queuedQuery;
        let txErr;
        try {
          await db.transaction((trx) => {
            const first = trx.raw('SELECT bad_param').then((res) => res);
            queuedQuery = trx.raw('SELECT should_not_run').then((res) => res);
            queuedQuery.catch(() => undefined);
            return Promise.all([first, queuedQuery]);
          });
        } catch (err) {
          txErr = err;
        }

        expect(txErr).to.be.an('error');
        expect(txErr.message).to.include('Validation failed for parameter');
        expect(connection.inTransaction).to.equal(false);
        expect(executedSql).to.deep.equal(['SELECT bad_param']);

        let queuedErr;
        try {
          await queuedQuery;
        } catch (err) {
          queuedErr = err;
        }
        expect(queuedErr).to.be.an('error');
        expect(queuedErr.message).to.include('Validation failed for parameter');

        executedSql.length = 0;
        const settled = await db.transaction((trx) =>
          Promise.allSettled([
            trx.raw('SELECT bad_param'),
            trx.raw('SELECT still_drains'),
          ])
        );
        expect(settled.map((r) => r.status)).to.deep.equal([
          'rejected',
          'fulfilled',
        ]);
        expect(executedSql).to.deep.equal([
          'SELECT bad_param',
          'SELECT still_drains',
        ]);
      } finally {
        await db.destroy();
      }
    });

    it('rejects queued savepoint queries on nested rollback without leaking or stalling outer queries', async () => {
      const executedSql = [];
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          if (request.sqlTextOrProcedure === 'SELECT inner_fail') {
            request.userCallback(new Error('savepoint failed'));
          }
          request.emit('requestCompleted');
        });
      });

      try {
        let innerQueued;
        let outerQueued;
        await db.transaction(async (trx) => {
          let innerErr;
          try {
            await trx.transaction((inner) => {
              const innerFail = inner
                .raw('SELECT inner_fail')
                .then((res) => res);
              innerQueued = inner.raw('SELECT inner_queued').then((res) => res);
              innerQueued.catch(() => undefined);
              outerQueued = trx.raw('SELECT outer_after').then((res) => res);
              return Promise.all([innerFail, innerQueued]);
            });
          } catch (err) {
            innerErr = err;
          }

          expect(innerErr).to.be.an('error');
          expect(innerErr.message).to.include('savepoint failed');
          expect(connection.inTransaction).to.equal(true);
          // Outer query queued before the savepoint rolled back must still resume and complete.
          await outerQueued;
        });

        expect(connection.inTransaction).to.equal(false);
        expect(executedSql).to.deep.equal([
          'SELECT inner_fail',
          'SELECT outer_after',
        ]);

        let queuedErr;
        try {
          await innerQueued;
        } catch (err) {
          queuedErr = err;
        }
        expect(queuedErr).to.be.an('error');
        expect(queuedErr.message).to.include('savepoint failed');
      } finally {
        await db.destroy();
      }
    });

    it('rejects unawaited queued queries on outer commit instead of running them after commit or across pool reuse', async () => {
      const executedSql = [];
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          request.emit('requestCompleted');
        });
      });

      try {
        let unawaited;
        await db.transaction(async (trx) => {
          const first = trx.raw('SELECT 1').then((res) => res);
          unawaited = trx.raw('SELECT 2').then((res) => res);
          unawaited.catch(() => undefined);
          await first;
        });

        let unawaitedErr;
        try {
          await unawaited;
        } catch (err) {
          unawaitedErr = err;
        }
        expect(unawaitedErr).to.be.an('error');
        expect(unawaitedErr.message).to.include(
          'Transaction query already complete'
        );

        // Next caller reusing the same connection runs only its own query.
        await db.raw('SELECT 3');
        expect(connection.inTransaction).to.equal(false);
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 3']);
      } finally {
        await db.destroy();
      }
    });

    it('preserves non-Error rollback reasons on queued queries and drains queries queued during beginTransaction', async () => {
      const executedSql = [];
      let finishBegin;
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.state.name = 'LoggedIn';
          request.emit('requestCompleted');
        });
      });

      const originalBegin = connection.beginTransaction.bind(connection);
      connection.beginTransaction = function (done) {
        if (!finishBegin) {
          this.state.name = 'SentClientRequest';
          finishBegin = () => {
            this.state.name = 'LoggedIn';
            done(new Error('begin failed'));
          };
          return;
        }
        originalBegin(done);
      };

      try {
        // Queue a query on the same connection while beginTransaction is in flight;
        // even when beginTransaction fails (no subsequent queries), the queued query must drain.
        const txPromise = db
          .transaction(
            async (trx) => {
              await trx.raw('SELECT unreachable');
            },
            { connection }
          )
          .catch((err) => err);
        await new Promise((resolve) => setImmediate(resolve));
        const queuedPromise = db
          .raw('SELECT during_begin')
          .connection(connection)
          .then((res) => res);
        await new Promise((resolve) => setImmediate(resolve));
        finishBegin();
        const [beginErr] = await Promise.all([txPromise, queuedPromise]);
        expect(beginErr).to.be.an('error');
        expect(beginErr.message).to.equal('begin failed');
        expect(executedSql).to.deep.equal(['SELECT during_begin']);

        // Rolling back with a truthy non-Error must not report "Connection to server was terminated."
        let secondQuery;
        let rollbackErr;
        try {
          await db.transaction(async (trx) => {
            const first = trx.raw('SELECT 1').then((res) => res);
            secondQuery = trx.raw('SELECT 2').then((res) => res);
            secondQuery.catch(() => undefined);
            await first;
            throw { status: 409 };
          });
        } catch (err) {
          rollbackErr = err;
        }
        expect(rollbackErr.status).to.equal(409);

        let secondErr;
        try {
          await secondQuery;
        } catch (err) {
          secondErr = err;
        }
        expect(secondErr).to.be.an('error');
        expect(secondErr.message).to.include(
          'Transaction rejected with non-error'
        );
        expect(secondErr.message).to.not.include(
          'Connection to server was terminated.'
        );
      } finally {
        await db.destroy();
      }
    });

    it('allows follow-up queries after a timeout and does not leak stale KnexTimeoutError on later clean close', async () => {
      const executedSql = [];
      let finishFirst;
      const { db, connection } = createTransactionalDb((request, conn) => {
        executedSql.push(request.sqlTextOrProcedure);
        conn.state.name = 'SentClientRequest';
        const finish = () => {
          conn.state.name = 'LoggedIn';
          request.emit('requestCompleted');
        };
        if (request.sqlTextOrProcedure === 'SELECT 1') {
          finishFirst = finish;
        } else {
          setImmediate(finish);
        }
      });

      try {
        await db.transaction(async (trx) => {
          let timedOut = false;
          try {
            await trx.raw('SELECT 1').timeout(10);
          } catch (err) {
            timedOut = err.name === 'KnexTimeoutError';
          }
          expect(timedOut).to.equal(true);
          expect(connection.__knex__disposed).to.be.an('error');
          const second = trx.raw('SELECT 2').then((res) => res);
          await new Promise((resolve) => setImmediate(resolve));
          // Confirm SELECT 2 actually queued behind the still-in-flight SELECT 1.
          expect(connection.execSql.callCount).to.equal(1);
          finishFirst();
          await second;
        });
        expect(executedSql).to.deep.equal(['SELECT 1', 'SELECT 2']);

        // Later clean close without an 'error' event must not report the stale KnexTimeoutError.
        connection.closed = true;
        connection.state.name = 'Final';
        connection.emit('end');

        let closeErr;
        try {
          await db.raw('SELECT 3');
        } catch (err) {
          closeErr = err;
        }
        expect(closeErr).to.be.an('error');
        expect(closeErr.message).to.include(
          'Connection to server was terminated.'
        );
        expect(closeErr.message).to.not.include('timeout');
      } finally {
        await db.destroy();
      }
    });

    it('rejects queries on an already-closed external Tedious connection', async () => {
      const db = knex({ client: 'mssql' });
      const closedExternalConn = Object.assign(new EventEmitter(), {
        closed: true,
        state: { name: 'Final' },
        execSql: sinon.spy(),
      });

      try {
        let err;
        try {
          await db.raw('SELECT 1').connection(closedExternalConn);
        } catch (caught) {
          err = caught;
        }
        expect(err).to.be.an('error');
        expect(err.message).to.include('Connection to server was terminated.');
        expect(closedExternalConn.execSql.callCount).to.equal(0);
      } finally {
        await db.destroy();
      }
    });

    it('emits error once on queued and closed-connection streams without throwing synchronously', async () => {
      const { db, connection } = createTransactionalDb((request, conn) => {
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.connected = false;
          conn.state.name = 'Final';
          request.emit('error', new Error('socket closed'));
          conn.emit('end');
        });
      });

      try {
        let queuedStreamErrors = 0;
        await db.transaction(async (trx) => {
          const first = trx.raw('SELECT 1').catch(() => undefined);
          const stream = trx.raw('SELECT 2').stream();
          const streamErrDone = new Promise((resolve) => {
            stream.on('error', () => {
              queuedStreamErrors += 1;
              resolve();
            });
          });
          await Promise.all([first, streamErrDone]);
          await new Promise((resolve) => setImmediate(resolve));
        });
        expect(queuedStreamErrors).to.equal(1);

        let closedStreamErrors = 0;
        const closedStream = db.raw('SELECT 3').connection(connection).stream();
        await new Promise((resolve) => {
          closedStream.on('error', () => {
            closedStreamErrors += 1;
            resolve();
          });
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(closedStreamErrors).to.equal(1);
      } finally {
        await db.destroy();
      }
    });

    it('rejects queued queries when their connection closes instead of hanging', async () => {
      const { db } = createTransactionalDb((request, conn) => {
        conn.state.name = 'SentClientRequest';
        setImmediate(() => {
          conn.connected = false;
          conn.state.name = 'Final';
          request.emit('error', new Error('socket closed'));
          conn.emit('end');
        });
      });

      try {
        const results = await db.transaction((trx) =>
          Promise.allSettled([trx.raw('SELECT 1'), trx.raw('SELECT 2')])
        );
        expect(results[0].status).to.equal('rejected');
        expect(results[1].status).to.equal('rejected');
        expect(results[1].reason.message).to.include(
          'Connection to server was terminated.'
        );

        let thirdErr;
        try {
          await db.raw('SELECT 3');
        } catch (err) {
          thirdErr = err;
        }
        expect(thirdErr).to.be.an('error');
        expect(thirdErr.message).to.include(
          'Connection to server was terminated.'
        );
      } finally {
        await db.destroy();
      }
    });
  });
});
