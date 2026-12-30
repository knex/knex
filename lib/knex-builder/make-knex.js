const { EventEmitter } = require('events');

const { Migrator } = require('../migrations/migrate/Migrator');
const Seeder = require('../migrations/seed/Seeder');
const FunctionHelper = require('./FunctionHelper');
const QueryInterface = require('../query/method-constants');
const merge = require('lodash/merge');
const batchInsert = require('../execution/batch-insert');
const { isObject } = require('../util/is');
const { setHiddenProperty } = require('../util/security');

const KNEX_FN = Symbol('knex');

const KNEX_PROPERTY_DEFINITIONS = {
  client: {
    get() {
      return this.context.client;
    },
    set(client) {
      this.context.client = client;
    },
    configurable: true,
  },

  userParams: {
    get() {
      return this.context.userParams;
    },
    set(userParams) {
      this.context.userParams = userParams;
    },
    configurable: true,
  },

  schema: {
    get() {
      return this.client.schemaBuilder();
    },
    configurable: true,
  },

  migrate: {
    get() {
      return new Migrator(this);
    },
    configurable: true,
  },

  seed: {
    get() {
      return new Seeder(this);
    },
    configurable: true,
  },

  fn: {
    get() {
      return new FunctionHelper(this.client);
    },
    configurable: true,
  },
};

// `knex` instances serve as proxies around `context` objects.  So, calling
// any of these methods on the `knex` instance will forward the call to
// the `knex.context` object. This ensures that `this` will correctly refer
// to `context` within each of these methods.
const CONTEXT_METHODS = [
  'raw',
  'batchInsert',
  'transaction',
  'transactionProvider',
  'initialize',
  'destroy',
  'ref',
  'withUserParams',
  'queryBuilder',
  'disableProcessing',
  'enableProcessing',
];

for (const m of CONTEXT_METHODS) {
  KNEX_PROPERTY_DEFINITIONS[m] = {
    value: function (...args) {
      return this.context[m](...args);
    },
    configurable: true,
  };
}

// Shared prototype for `knex` and transaction functions so instances stay
// callable without redefining QueryInterface, context, or EventEmitter methods.
const KNEX_PROTOTYPE = Object.create(Function.prototype);
Object.defineProperties(KNEX_PROTOTYPE, KNEX_PROPERTY_DEFINITIONS);
Object.assign(KNEX_PROTOTYPE, EventEmitter.prototype);

function defineQueryInterfaceMethod(method) {
  // Skip properties already on the prototype chain and optional transaction
  // properties whose absence is checked on root instances or outer transactions
  if (
    method in KNEX_PROTOTYPE ||
    method === 'isTransaction' ||
    method === 'parentTransaction'
  ) {
    return;
  }
  KNEX_PROTOTYPE[method] = function () {
    const builder = this.queryBuilder();
    return builder[method].apply(builder, arguments);
  };
}

for (let i = 0; i < QueryInterface.length; i++) {
  defineQueryInterfaceMethod(QueryInterface[i]);
}

function makeKnex(client) {
  // The object we're potentially using to kick off an initial chain.
  function knex(tableName, options) {
    return createQueryBuilder(knex.context, tableName, options);
  }

  Object.setPrototypeOf(knex, KNEX_PROTOTYPE);
  EventEmitter.call(knex);

  const knexContext = Object.create(KNEX_CONTEXT_PROTOTYPE);
  knexContext[KNEX_FN] = knex;
  knexContext.client = client;
  knexContext.userParams = {};
  knex.context = knexContext;

  knex._internalListeners = [];

  // Passthrough all "start" and "query" events to the knex object.
  _addInternalListener(knex, 'start', (obj) => {
    knex.emit('start', obj);
  });
  _addInternalListener(knex, 'query', (obj) => {
    knex.emit('query', obj);
  });
  _addInternalListener(knex, 'query-error', (err, obj) => {
    knex.emit('query-error', err, obj);
  });
  _addInternalListener(knex, 'query-response', (response, obj, builder) => {
    knex.emit('query-response', response, obj, builder);
  });

  return knex;
}

// Plain object prototype (not a named class) so async stack traces continue to
// report `at Object.queryBuilder (...)`.
const KNEX_CONTEXT_PROTOTYPE = {
  queryBuilder() {
    return this.client.queryBuilder();
  },

  raw() {
    return this.client.raw.apply(this.client, arguments);
  },

  batchInsert(table, batch, chunkSize = 1000) {
    return batchInsert(this, table, batch, chunkSize);
  },

  // Creates a new transaction.
  // If container is provided, returns a promise for when the transaction is resolved.
  // If container is not provided, returns a promise with a transaction that is resolved
  // when transaction is ready to be used.
  transaction(container, _config) {
    // Overload support of `transaction(config)`
    if (!_config && isObject(container)) {
      _config = container;
      container = null;
    }

    const config = Object.assign({}, _config);
    config.userParams = this.userParams || {};
    if (config.doNotRejectOnRollback === undefined) {
      config.doNotRejectOnRollback = true;
    }

    return this._transaction(container, config);
  },

  // Internal method that actually establishes the Transaction.  It makes no assumptions
  // about the `config` or `outerTx`, and expects the caller to handle these details.
  _transaction(container, config, outerTx = null) {
    if (container) {
      const trx = this.client.transaction(container, config, outerTx);
      return trx;
    } else {
      return new Promise((resolve, reject) => {
        this.client.transaction(resolve, config, outerTx).catch(reject);
      });
    }
  },

  transactionProvider(config) {
    let trx;
    return () => {
      if (!trx) {
        trx = this.transaction(undefined, config);
      }
      return trx;
    };
  },

  // Typically never needed, initializes the pool for a knex client.
  initialize(config) {
    return this.client.initializePool(config);
  },

  // Convenience method for tearing down the pool.
  destroy(callback) {
    return this.client.destroy(callback);
  },

  ref(ref) {
    return this.client.ref(ref);
  },

  // Do not document this as public API until naming and API is improved for general consumption
  // This method exists to disable processing of internal queries in migrations
  disableProcessing() {
    if (this.userParams.isProcessingDisabled) {
      return;
    }
    this.userParams.wrapIdentifier = this.client.config.wrapIdentifier;
    this.userParams.postProcessResponse =
      this.client.config.postProcessResponse;
    this.client.config.wrapIdentifier = null;
    this.client.config.postProcessResponse = null;
    this.userParams.isProcessingDisabled = true;
  },

  // Do not document this as public API until naming and API is improved for general consumption
  // This method exists to enable execution of non-internal queries with consistent identifier naming in migrations
  enableProcessing() {
    if (!this.userParams.isProcessingDisabled) {
      return;
    }
    this.client.config.wrapIdentifier = this.userParams.wrapIdentifier;
    this.client.config.postProcessResponse =
      this.userParams.postProcessResponse;
    this.userParams.isProcessingDisabled = false;
  },

  withUserParams(params) {
    const knexFn = this[KNEX_FN];
    let clonedClient;
    if (this.client) {
      clonedClient = Object.create(this.client.constructor.prototype); // Clone client to avoid leaking listeners that are set on it
      merge(clonedClient, this.client);
      clonedClient.config = Object.assign({}, this.client.config); // Clone client config to make sure they can be modified independently

      if (this.client.config.password) {
        setHiddenProperty(clonedClient.config, this.client.config);
      }

      if (knexFn._internalListeners) {
        knexFn._internalListeners.forEach(({ eventName, listener }) => {
          clonedClient.removeListener(eventName, listener); // Remove duplicates for copies
        });
      }
    }

    const knexClone = makeKnex(clonedClient);
    for (const key of Reflect.ownKeys(knexFn)) {
      if (
        Object.prototype.propertyIsEnumerable.call(knexFn, key) &&
        !Object.prototype.hasOwnProperty.call(knexClone, key) &&
        !(key in KNEX_PROTOTYPE)
      ) {
        knexClone[key] = knexFn[key];
      }
    }
    _copyEventListeners('query', knexFn, knexClone);
    _copyEventListeners('query-error', knexFn, knexClone);
    _copyEventListeners('query-response', knexFn, knexClone);
    _copyEventListeners('start', knexFn, knexClone);
    knexClone.userParams = params;
    return knexClone;
  },
};

function _copyEventListeners(eventName, sourceKnex, targetKnex) {
  const listeners = sourceKnex.listeners(eventName);
  listeners.forEach((listener) => {
    targetKnex.on(eventName, listener);
  });
}

function _addInternalListener(knex, eventName, listener) {
  knex.client.on(eventName, listener);
  knex._internalListeners.push({
    eventName,
    listener,
  });
}

function createQueryBuilder(knexContext, tableName, options) {
  const qb = knexContext.queryBuilder();
  if (!tableName)
    knexContext.client.logger.warn(
      'calling knex without a tableName is deprecated. Use knex.queryBuilder() instead.'
    );
  return tableName ? qb.table(tableName, options) : qb;
}

makeKnex.defineQueryInterfaceMethod = defineQueryInterfaceMethod;

module.exports = makeKnex;
