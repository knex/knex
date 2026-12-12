const assert = require('assert');
const { expect } = require('chai');
const sinon = require('sinon');
const Client = require('../../../lib/client');

class TestClient extends Client {
  constructor(config = {}) {
    super({ ...config, client: 'test' });
    this.driverName = null;
  }

  validateConnection() {
    return true;
  }
}

describe('Client pool settings', () => {
  afterEach(() => {
    sinon.restore();
  });

  it('closes the raw connection when afterCreate throws', async () => {
    const client = new TestClient();
    const connection = {};
    client.acquireRawConnection = sinon.stub().resolves(connection);
    client.destroyRawConnection = sinon.stub().resolves();
    const error = new Error('setup failed');
    const poolConfig = client.getPoolSettings({
      afterCreate() {
        throw error;
      },
    });

    await assert.rejects(poolConfig.create(), (err) => err === error);
    sinon.assert.calledOnceWithExactly(client.destroyRawConnection, connection);
  });

  it('preserves the afterCreate error when closing also fails', async () => {
    const client = new TestClient();
    client.acquireRawConnection = sinon.stub().resolves({});
    client.destroyRawConnection = sinon
      .stub()
      .rejects(new Error('close failed'));
    const warn = sinon.stub(client.logger, 'warn');
    const error = new Error('setup failed');
    const poolConfig = client.getPoolSettings({
      afterCreate(connection, done) {
        done(error);
      },
    });

    await assert.rejects(poolConfig.create(), (err) => err === error);
    sinon.assert.calledOnceWithMatch(warn, sinon.match(/close failed/));
  });

  it('awaits async pool.validate and rejects when it returns false', async () => {
    const client = new TestClient();
    const userValidate = sinon.spy(async () => false);

    const poolConfig = client.getPoolSettings({ validate: userValidate });
    const result = await poolConfig.validate({});

    expect(userValidate.calledOnce).to.be.true;
    expect(result).to.be.false;
  });

  it('rejects connections past max lifetime', async () => {
    const client = new TestClient();
    const poolConfig = client.getPoolSettings({
      maxConnectionLifetimeMillis: 1,
    });
    const connection = { __knexLifetimeLimit: -1 };

    const result = await poolConfig.validate(connection);

    expect(result).to.be.false;
  });

  it('refreshes config and drops connection when expired on validate', async () => {
    const client = new TestClient();
    const providerResult = { host: 'new-host' };
    client.connectionConfigProvider = sinon.stub().resolves(providerResult);
    client.connectionConfigExpirationChecker = sinon.stub().returns(true);

    const poolConfig = client.getPoolSettings({});
    const result = await poolConfig.validate({});

    expect(client.connectionConfigProvider.calledOnce).to.be.true;
    expect(client.connectionSettings).to.deep.equal(providerResult);
    expect(result).to.be.false;
  });

  it('does not warn when pool.validate is provided', () => {
    const client = new TestClient();
    const warnSpy = sinon.spy(client.logger, 'warn');

    client.getPoolSettings({ validate: () => true });

    expect(warnSpy.called).to.be.false;
  });

  it('logs and rejects when user validate throws', async () => {
    const client = new TestClient();
    const warnSpy = sinon.spy(client.logger, 'warn');
    const userValidate = sinon.stub().rejects(new Error('boom'));

    const poolConfig = client.getPoolSettings({ validate: userValidate });
    const result = await poolConfig.validate({});

    expect(userValidate.calledOnce).to.be.true;
    expect(warnSpy.calledOnce).to.be.true;
    expect(warnSpy.firstCall.args[0]).to.contain(
      'Pool validate threw an error: boom'
    );
    expect(result).to.be.false;
  });

  it('assigns lifetime with jitter when missing and keeps valid', async () => {
    const clock = sinon.useFakeTimers({ now: 1000 });
    const client = new TestClient();
    sinon.stub(Math, 'random').returns(0.5); // halfway jitter
    const poolConfig = client.getPoolSettings({
      maxConnectionLifetimeMillis: 1000,
      maxConnectionLifetimeJitterMillis: 1000,
    });
    const connection = {};

    let result = await poolConfig.validate(connection);
    expect(result).to.be.true;

    // Advance to just before expiry (base + jitter/2)
    clock.tick(1000 + 500 - 1);
    result = await poolConfig.validate(connection);
    expect(result).to.be.true;

    // Advance past expiry
    clock.tick(2);
    result = await poolConfig.validate(connection);
    expect(result).to.be.false;

    clock.restore();
  });

  it('throws when expiration checker stays true after refresh', async () => {
    const client = new TestClient();
    const providerResult = {
      host: 'newer',
      expirationChecker: () => true,
    };
    client.connectionConfigProvider = sinon.stub().resolves(providerResult);
    const checker = sinon.stub().returns(true);
    client.connectionConfigExpirationChecker = checker;

    const poolConfig = client.getPoolSettings({});
    let caught;
    try {
      await poolConfig.validate({});
    } catch (err) {
      caught = err;
    }
    expect(caught).to.be.an('error');
    expect(caught.message).to.contain(
      'Connection configuration still reported expired after refresh'
    );
    expect(client.connectionSettings).to.deep.equal({ host: 'newer' });
    expect(client.connectionConfigExpirationChecker).to.be.a('function');
    expect(client.connectionConfigProvider.calledOnce).to.be.true;
  });
});
