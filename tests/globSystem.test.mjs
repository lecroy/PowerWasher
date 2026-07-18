import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GlobSystem } from '../src/globSystem.js';

// A ~1m-tall lumpy sphere standing on the origin — the subject-spec shape
// convention (meters, bottom-center origin).
function makeSubjectBody() {
  const geo = new THREE.IcosahedronGeometry(0.5, 2);
  geo.translate(0, 0.5, 0);
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
}

function makeSystem(tuning = {}) {
  const globs = new GlobSystem();
  const body = makeSubjectBody();
  globs.setSubject(body, {
    globTuning: {
      targetPieces: 8,
      goldChance: 0,
      armorChance: 0,
      clusterChance: 0,
      minY: 0.1,
      seed: 5,
      ...tuning,
    },
  });
  return { globs, body };
}

test('spawn places the tuned number of globs on the surface', () => {
  const { globs } = makeSystem();
  assert.equal(globs.spawn(1), 8);
  assert.equal(globs.objects.length, 8);
});

test('spawn layout is deterministic per subject and wave', () => {
  const a = makeSystem();
  const b = makeSystem();
  a.globs.spawn(3);
  b.globs.spawn(3);
  const posA = a.globs.objects.map((m) => m.position.toArray().map((v) => +v.toFixed(5)));
  const posB = b.globs.objects.map((m) => m.position.toArray().map((v) => +v.toFixed(5)));
  assert.deepEqual(posA, posB);
  // A different wave reshuffles.
  b.globs.spawn(4);
  const posC = b.globs.objects.map((m) => m.position.toArray().map((v) => +v.toFixed(5)));
  assert.notDeepEqual(posA, posC);
});

test('globs respect the waterline floor and minimum spacing', () => {
  const { globs } = makeSystem();
  globs.spawn(1);
  for (const mesh of globs.objects) {
    assert.ok(mesh.position.y >= 0.1 - 0.03, `glob at y=${mesh.position.y}`);
  }
  for (let i = 0; i < globs.objects.length; i++) {
    for (let j = i + 1; j < globs.objects.length; j++) {
      const d = globs.objects[i].position.distanceTo(globs.objects[j].position);
      assert.ok(d >= 0.08, `globs ${i},${j} only ${d.toFixed(3)}m apart`);
    }
  }
});

test('plain tar destroys in one hit', () => {
  const { globs } = makeSystem();
  globs.spawn(1);
  const result = globs.hit(globs.objects[0], { armorDamage: 1 });
  assert.equal(result.type, 'destroyed');
});

test('hardened crusts take multiple hits and report cling feedback', () => {
  const { globs } = makeSystem({ armorChance: 1 });
  globs.spawn(1);
  const crust = globs.objects.find((m) => m.userData.isArmored);
  assert.ok(crust, 'expected an armored crust');
  const maxHp = crust.userData.maxHp;
  assert.ok(maxHp >= 2);
  let hits = 0;
  let result;
  do {
    result = globs.hit(crust, {
      armorDamage: 1,
      pressure: 1.2,
      incomingDirection: new THREE.Vector3(0, 0, -1),
      impactPoint: new THREE.Vector3(0, 0.5, 1),
    });
    hits++;
  } while (result.type === 'damaged' && hits < 10);
  assert.equal(result.type, 'destroyed');
  assert.equal(hits, maxHp);
});

test('higher armor damage and Power Surge break crusts faster', () => {
  const { globs } = makeSystem({ armorChance: 1 });
  globs.spawn(1);
  const twoHp = globs.objects.find((m) => m.userData.maxHp === 2);
  if (twoHp) {
    assert.equal(globs.hit(twoHp, { armorDamage: 2 }).type, 'destroyed');
  }
  const other = globs.objects.find((m) => m.userData.isArmored && m !== twoHp);
  if (other) {
    assert.equal(globs.hit(other, { forceDestroy: true }).type, 'destroyed');
  }
});

test('oil pockets split into four tar droplets on the surface', () => {
  const { globs } = makeSystem({ clusterChance: 1 });
  globs.spawn(1);
  const pocket = globs.objects.find((m) => m.userData.isCluster);
  assert.ok(pocket, 'expected an oil pocket');
  const before = globs.objects.length;
  const result = globs.hit(pocket, { armorDamage: 1 });
  assert.equal(result.type, 'split');
  assert.equal(result.children.length, 4);
  for (const child of result.children) {
    assert.equal(child.userData.isCluster, false);
    assert.ok(globs.objects.includes(child));
  }
  // The pocket itself is removed by main.js after the blast; children remain.
  globs.remove(pocket);
  assert.equal(globs.objects.length, before - 1 + 4);
});

test('collectHits honors brush radius and the back-face guard', () => {
  const { globs, body } = makeSystem();
  globs.spawn(1);
  body.updateMatrixWorld(true);
  const mesh = globs.objects[0];
  const worldPos = new THREE.Vector3();
  mesh.getWorldPosition(worldPos);
  const worldNormal = globs.refreshWorldNormal(mesh).clone();

  // Stream flowing INTO the surface hits the glob...
  const into = worldNormal.clone().negate();
  assert.ok(globs.collectHits(worldPos, 0.05, into).includes(mesh));
  // ...a stream from behind the subject does not.
  assert.ok(!globs.collectHits(worldPos, 0.05, worldNormal).includes(mesh));
  // ...and a far-away aim point collects nothing.
  const far = worldPos.clone().add(new THREE.Vector3(5, 0, 0));
  assert.equal(globs.collectHits(far, 0.05, into).length, 0);
});

test('remove() takes globs out of play and hit points', () => {
  const { globs } = makeSystem({ armorChance: 1 });
  globs.spawn(1);
  const mesh = globs.objects[0];
  globs.remove(mesh);
  assert.ok(!globs.objects.includes(mesh));
  assert.equal(globs.hitPointsFor(mesh), 0);
});
