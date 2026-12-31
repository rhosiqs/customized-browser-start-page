import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CITIES } from '../src/cities.js';

const zoneOf = name => CITIES.find(([city, , others = []]) => city === name || others.includes(name))?.[1];

test('every city has a name, a zone and only non-empty other names', () => {
  assert.ok(Object.isFrozen(CITIES));
  for (const [name, zone, others = []] of CITIES) {
    for (const text of [name, zone, ...others]) {
      assert.ok(typeof text === 'string' && text && text === text.trim(), `bad text in the row of ${name}`);
    }
  }
});

test('every city zone is accepted by Intl', () => {
  for (const [name, zone] of CITIES) {
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en-US', { timeZone: zone }), `${name}: ${zone}`);
  }
});

test('no city name appears twice', () => {
  const seen = new Set();
  for (const [name, , others = []] of CITIES) {
    for (const text of [name, ...others]) {
      const key = text.toLowerCase();
      assert.ok(!seen.has(key), `${text} appears twice`);
      seen.add(key);
    }
  }
});

test('well-known cities map to the right zone', () => {
  assert.equal(zoneOf('Beijing'), 'Asia/Shanghai');
  assert.equal(zoneOf('Boston'), 'America/New_York');
  assert.equal(zoneOf('San Francisco'), 'America/Los_Angeles');
  assert.equal(zoneOf('New Delhi'), 'Asia/Kolkata');
  assert.equal(zoneOf('台北'), 'Asia/Taipei');
  assert.equal(zoneOf('紐約'), 'America/New_York');
  assert.equal(zoneOf('Phoenix'), 'America/Phoenix');
});
