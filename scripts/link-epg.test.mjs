import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameKey } from './link-epg.mjs';

test('nameKey ignora acentos, calidad y signos', () => {
  assert.equal(nameKey('Antena 3 HD'), nameKey('antena3'));
  assert.equal(nameKey('Telemadrid (1080p)'), 'telemadrid');
  assert.equal(nameKey('Cuatro FHD'), 'cuatro');
  assert.equal(nameKey('Canal Sur Andalucía'), 'canalsurandalucia');
  assert.equal(nameKey('ES - M+ Baloncesto'), nameKey('M+ Baloncesto'));
  assert.notEqual(nameKey('La 1'), nameKey('La 2'));
});
