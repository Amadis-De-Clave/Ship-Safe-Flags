import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countryEditor, updateCountryRules } from '../src/attributeRules.ts';

test('blank countries add no rule and remove an existing country rule', () => {
  const other = { attribute: 'tier', operator: 'equals', value: 3 };
  assert.deepEqual(updateCountryRules([other], ' , '), [other]);
  const rules = [other, { attribute: 'country', operator: 'in', values: ['US'] }];
  assert.deepEqual(updateCountryRules(rules, ''), [other]);
});

test('country edits preserve other rules, order, and supported rule fields', () => {
  const rules = [
    { attribute: 'tier', operator: 'equals', value: 3 },
    { attribute: 'country', operator: 'in', values: ['US', 'CA'], value: true },
    { attribute: 'active', operator: 'equals', value: false }
  ];
  assert.deepEqual(countryEditor(rules), { editable: true, value: 'US, CA' });
  assert.deepEqual(updateCountryRules(rules, ' GB, FR '), [
    rules[0], { ...rules[1], values: ['GB', 'FR'] }, rules[2]
  ]);
  assert.deepEqual(updateCountryRules([rules[0]], 'US'), [
    rules[0], { attribute: 'country', operator: 'in', values: ['US'] }
  ]);
});

test('country rules the form cannot represent stay unchanged', () => {
  const cases = [
    [{ attribute: 'country', operator: 'equals', value: 'US' }],
    [{ attribute: 'country', operator: 'in', values: ['US'] }, { attribute: 'country', operator: 'in', values: ['CA'] }],
    [{ attribute: 'country', operator: 'in', values: ['US', 1] }],
    [{ attribute: 'country', operator: 'in', values: ['US,CA'] }],
    [{ attribute: 'country', operator: 'in', values: ['US\nCA'] }],
    [{ attribute: 'country', operator: 'in', values: [' US '] }]
  ];
  for (const rules of cases) {
    assert.equal(countryEditor(rules).editable, false);
    assert.deepEqual(updateCountryRules(rules, ''), rules);
  }
});
