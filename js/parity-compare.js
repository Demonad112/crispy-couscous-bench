/* Parity comparator shared by the Workbench UI and its unit tests.
   Engines encode ±infinity as the strings "inf"/"-inf"; a JS engine may also hand back Infinity. Both mean the same
   value, so inf == inf is a match. Finite numbers match within 0.1 absolute or 0.01% relative, whichever is larger. */
(function (global) {
  'use strict';

  function normalize(value) {
    if (value === 'inf') return Infinity;
    if (value === '-inf') return -Infinity;
    return value;
  }

  function equivalent(a, b) {
    const x = normalize(a);
    const y = normalize(b);
    if (typeof x !== 'number' || typeof y !== 'number') return false;
    if (Number.isNaN(x) || Number.isNaN(y)) return false;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return x === y;
    return Math.abs(x - y) <= Math.max(0.1, Math.max(Math.abs(x), Math.abs(y)) * 0.0001);
  }

  const api = { equivalent };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.PoB2ParityCompare = api;
})(typeof window !== 'undefined' ? window : globalThis);
