import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Disposition, STAGES } from '../src/disposition.js';

function makeDisposition(overrides = {}) {
  const events = [];
  const moodGroup = new THREE.Group();
  const disposition = new Disposition({
    moodGroup,
    onStageChange: (next, prev, dir) => events.push({ next: next.id, prev: prev.id, dir }),
    ...overrides,
  });
  return { disposition, moodGroup, events };
}

test('stages promote at their floors in order', () => {
  const { disposition, events } = makeDisposition();
  assert.equal(disposition.stage.id, 'distressed');
  disposition.setCleanFraction(0.01);
  assert.equal(disposition.stage.id, 'distressed');
  // The first brightening lands within seconds of spraying (~one brush spot).
  disposition.setCleanFraction(0.015);
  assert.equal(disposition.stage.id, 'wary');
  disposition.setCleanFraction(0.4);
  assert.equal(disposition.stage.id, 'trusting');
  disposition.setCleanFraction(0.6);
  assert.equal(disposition.stage.id, 'happy');
  disposition.setCleanFraction(0.82);
  assert.equal(disposition.stage.id, 'overjoyed');
  assert.deepEqual(events.map((e) => e.next), ['wary', 'trusting', 'happy', 'overjoyed']);
  assert.ok(events.every((e) => e.dir === 1));
});

test('a large jump promotes through multiple stages with events for the path', () => {
  const { disposition, events } = makeDisposition();
  disposition.setCleanFraction(0.7);
  assert.equal(disposition.stage.id, 'happy');
  // One event per resolution call, describing the transition taken.
  assert.equal(events.length, 1);
  assert.equal(events[0].prev, 'distressed');
  assert.equal(events[0].next, 'happy');
});

test('hysteresis prevents boundary flicker', () => {
  const { disposition, events } = makeDisposition();
  disposition.setCleanFraction(0.32);
  assert.equal(disposition.stage.id, 'trusting');
  // Dipping just below the floor keeps the stage...
  disposition.setCleanFraction(0.3);
  assert.equal(disposition.stage.id, 'trusting');
  // ...dropping past the band demotes.
  disposition.setCleanFraction(0.28);
  assert.equal(disposition.stage.id, 'wary');
  assert.equal(events.at(-1).dir, -1);
});

test('spray contact suppresses shivering (the calming beat)', () => {
  const { disposition } = makeDisposition();
  for (let i = 0; i < 60; i++) disposition.update(1 / 60, { sprayContact: false });
  const shivering = disposition.debugInfo().suppression;
  assert.ok(shivering > 0.9, `expected full shiver, got ${shivering}`);
  for (let i = 0; i < 90; i++) disposition.update(1 / 60, { sprayContact: true });
  const calmed = disposition.debugInfo().suppression;
  assert.ok(calmed < 0.2, `expected suppressed shiver, got ${calmed}`);
});

test('object archetype lists when grimy and rights itself when clean', () => {
  const { disposition, moodGroup } = makeDisposition({ archetype: 'object' });
  for (let i = 0; i < 120; i++) disposition.update(1 / 60, {});
  const grimyList = moodGroup.rotation.z;
  assert.ok(grimyList > 0.05, `expected a visible list, got ${grimyList}`);
  disposition.setCleanFraction(1);
  for (let i = 0; i < 300; i++) disposition.update(1 / 60, {});
  assert.ok(Math.abs(moodGroup.rotation.z) < 0.02, `expected righted hull, got ${moodGroup.rotation.z}`);
  // Objects never shiver or squash.
  assert.equal(moodGroup.scale.y, 1);
});

test('animal posture recovers as stages climb', () => {
  const { disposition, moodGroup } = makeDisposition();
  for (let i = 0; i < 120; i++) disposition.update(1 / 60, { sprayContact: true }); // suppress shiver noise
  const slumped = moodGroup.rotation.x;
  assert.ok(slumped > 0.05, `expected a slump, got ${slumped}`);
  disposition.setCleanFraction(0.85);
  for (let i = 0; i < 300; i++) disposition.update(1 / 60, { sprayContact: true });
  assert.ok(moodGroup.rotation.x < 0.02, `expected upright posture, got ${moodGroup.rotation.x}`);
});

test('stage promotion kicks the perk-up bounce', () => {
  const { disposition, moodGroup } = makeDisposition();
  disposition.setCleanFraction(0.1);
  let peak = 0;
  for (let i = 0; i < 60; i++) {
    disposition.update(1 / 60, {});
    peak = Math.max(peak, moodGroup.position.y);
  }
  assert.ok(peak > 0.01, `expected a bounce, got peak ${peak}`);
});

test('the stage table is monotonic and complete', () => {
  assert.equal(STAGES[0].min, 0);
  for (let i = 1; i < STAGES.length; i++) {
    assert.ok(STAGES[i].min > STAGES[i - 1].min);
    assert.ok(STAGES[i].face.length > 0);
  }
});
