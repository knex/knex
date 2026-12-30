const { expect } = require('chai');
const sinon = require('sinon');
const { containsUndefined } = require('../../../lib/util/helpers');

describe('containsUndefined', () => {
  it('handles primitives, functions, and special objects', () => {
    expect(containsUndefined(undefined)).to.equal(true);
    expect(containsUndefined(null)).to.equal(false);
    expect(containsUndefined(0)).to.equal(false);
    expect(containsUndefined('')).to.equal(false);
    expect(containsUndefined(false)).to.equal(false);
    expect(containsUndefined(Function.prototype)).to.equal(false);
    expect(containsUndefined(new Date())).to.equal(false);
    expect(containsUndefined(new Uint8Array([1, 2]))).to.equal(false);
    expect(
      containsUndefined({ toSQL: Function.prototype, ignored: undefined })
    ).to.equal(false);
  });

  it('detects undefined in arrays and plain objects', () => {
    expect(containsUndefined([1, 'a', null])).to.equal(false);
    expect(containsUndefined([1, undefined, 2])).to.equal(true);
    expect(containsUndefined([[1], [undefined]])).to.equal(true);

    expect(containsUndefined({ a: 1, b: { c: 'x' } })).to.equal(false);
    expect(containsUndefined({ a: 1, b: { c: undefined } })).to.equal(true);
    expect(
      containsUndefined(Object.assign(Object.create(null), { a: undefined }))
    ).to.equal(true);
  });

  it('short-circuits on plain objects once undefined is found', () => {
    const laterKeyGetter = sinon.spy();
    const obj = { a: undefined };
    Object.defineProperty(obj, 'b', {
      enumerable: true,
      get: laterKeyGetter,
    });
    expect(containsUndefined(obj)).to.equal(true);
    expect(laterKeyGetter.called).to.equal(false);
  });
});
