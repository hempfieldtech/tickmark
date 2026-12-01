import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsTouchDrag, dragData } from '../public/touch-drag.js';

const ua = (userAgent) => ({ userAgent });
const store = (v) => ({ getItem: () => v });

test('touch dragging: only Firefox for Android, unless forced', () => {
  assert.equal(needsTouchDrag(ua('Mozilla/5.0 (Android 14; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0'), null), true);
  assert.equal(needsTouchDrag(ua('Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), null), false);
  assert.equal(needsTouchDrag(ua('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), null), false);
  assert.equal(needsTouchDrag(ua('Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0'), null), false);
  assert.equal(needsTouchDrag(ua('Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0'), store('on')), true);
  assert.equal(needsTouchDrag(ua('Mozilla/5.0 (Android 14; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0'), store('off')), false);
  assert.equal(needsTouchDrag(ua('x'), { getItem() { throw new Error('blocked'); } }), false);
});

test('touch dragging: the drag data store', () => {
  const dt = dragData();
  dt.setData('application/x-tickmark-card', '{"line":3}');
  dt.setData('text/plain', 'Buy milk');
  dt.setData('text/plain', 'Buy oat milk');
  assert.deepEqual(dt.types, ['application/x-tickmark-card', 'text/plain']);
  assert.equal(dt.getData('text/plain'), 'Buy oat milk');
  assert.equal(dt.getData('text/html'), '');
  dt.clearData('text/plain');
  assert.deepEqual(dt.types, ['application/x-tickmark-card']);
  dt.clearData();
  assert.deepEqual(dt.types, []);
});
