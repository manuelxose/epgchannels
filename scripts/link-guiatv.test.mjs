import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposeLinks } from './link-guiatv.mjs';

const platform = [
  { tdtId: 'p33', slug: 'canal-33', name: '33', country: 'ES' },
  { tdtId: 'pla1', slug: 'la-1', name: 'La 1', country: 'ES' },
  { tdtId: 'ptv3', slug: 'tv3', name: 'TV3', country: 'ES' },
  { tdtId: 'ptv3b', slug: 'tv3-int', name: 'TV3', country: 'INT' },
  { tdtId: 'pmx', slug: 'canal-5-mx', name: 'Canal 5', country: 'MX' },
];

test('links by slug or by a unique name, never an ambiguous or foreign one', () => {
  const guiatv = [
    { id: 'la-1', name: 'La 1 HD' },     // same slug
    { id: 'el-33', name: '33' },         // unique name
    { id: 'tv3', name: 'TV3' },          // slug wins over the two "TV3" names
    { id: 'canal-5', name: 'Canal 5' },  // only in Mexico: not linked
  ];
  const { links, review } = proposeLinks(guiatv, platform, new Set());
  assert.deepEqual(links.map((l) => [l.guiatvSlug, l.slug, l.by]), [['la-1', 'la-1', 'slug'], ['el-33', 'canal-33', 'name'], ['tv3', 'tv3', 'slug']]);
  assert.deepEqual(review, []);
});

test('two GuíaTV channels with one name go to review, and existing links are kept', () => {
  const guiatv = [{ id: 'tv3-a', name: 'TV3' }, { id: 'tv3-b', name: 'TV3' }, { id: 'la-1', name: 'La 1' }];
  const { links, review } = proposeLinks(guiatv, platform, new Set(['pla1']));
  assert.deepEqual(links, []);
  assert.equal(review.length, 2);
});
