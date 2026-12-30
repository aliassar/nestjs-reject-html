import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findHtml } from '../dist/detect-html.js';

test('finds markup', () => {
  for (const value of [
    '<script>alert(1)</script>', '<ScRiPt src=//x>', '<svg/onload=alert(1)>', '<img src=x onerror=alert(1)', '</textarea><b>',
    '<!--', '<?xml ?>', '<<script>', 'a<b',
  ])
    assert.deepEqual(findHtml({ value }), ['value'], value);
});

test('leaves ordinary values alone', () => {
  assert.equal(findHtml({ a: 'x < y', b: 1, c: null, d: undefined, e: true, f: Buffer.from('<b>'), g: 'JavaScript: The Good Parts' }), undefined);
  assert.equal(findHtml(undefined), undefined);
});

test('handles objects that refer to themselves', () => {
  const field: any = { value: 'ok' };
  field.fields = { field };
  assert.equal(findHtml({ field }), undefined);
  assert.equal(findHtml({ field }, [['field', '*', '*', 'x']]), undefined);
  field.value = '<b>';
  assert.deepEqual(findHtml({ field }), ['field', 'value']);
});

test('does not leave an accepted field through a reference to the whole body', () => {
  const body: any = { content: { value: '<b>' }, file: {} };
  body.file.fields = body;
  assert.equal(findHtml(body, [['content']]), undefined);
  assert.deepEqual(findHtml(body), ['content', 'value']);
});

test('checks an object again where it is not accepted', () => {
  const shared = { html: '<b>' };
  assert.deepEqual(findHtml({ a: shared, b: shared }, [['a']]), ['b', 'html']);
  assert.deepEqual(findHtml({ a: shared, b: shared }, [['b']]), ['a', 'html']);
});

test('takes a deep body without overflowing the stack or slowing down', () => {
  let deep: unknown = '<b>';
  for (let i = 0; i < 50_000; i++) deep = [deep];
  const start = performance.now();
  assert.equal(findHtml(deep)?.length, 50_000);
  assert.ok(performance.now() - start < 1000);
});
