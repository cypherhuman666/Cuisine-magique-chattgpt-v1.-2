import test from 'node:test';
import assert from 'node:assert/strict';
import { instantsVideo, imagesAssezDifferentes, signatureVisuelle } from '../js/capture-visuelle.js';

test('la vidéo est échantillonnée en un nombre limité de vues', () => {
  const t = instantsVideo(30, 8, 3.75);
  assert.ok(t.length > 0 && t.length <= 8);
  assert.ok(t.every((x) => x >= 0 && x < 30));
  assert.deepEqual(instantsVideo(0), []);
});

test('les images presque identiques sont écartées', () => {
  const a = Array(64).fill(100);
  const b = Array(64).fill(104);
  const c = Array(64).fill(160);
  assert.equal(imagesAssezDifferentes(a, b), false);
  assert.equal(imagesAssezDifferentes(a, c), true);
});

test('la signature d’image est compacte et stable', () => {
  const data = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < 64; i++) { data[i * 4] = 100; data[i * 4 + 1] = 100; data[i * 4 + 2] = 100; data[i * 4 + 3] = 255; }
  const s = signatureVisuelle({ data, width: 8, height: 8 });
  assert.equal(s.length, 64);
  assert.ok(s.every((v) => v === 100));
});
