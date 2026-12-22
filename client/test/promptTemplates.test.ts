import assert from 'node:assert/strict';
import { fillTemplate, initialBlankValues, insertTemplate, matchesTemplate, templateBlanks, type PromptTemplate } from '../src/lib/projects/promptTemplates';

const body = 'Review {{pr}} in {{ repo }} on {{date}}. Then {{pr}} again. Not a blank: {{1x}} {{}}';
assert.deepEqual(templateBlanks(body), ['pr', 'repo', 'date']);
assert.deepEqual(templateBlanks('no blanks'), []);

const values = initialBlankValues(['pr', 'Date'], new Date(2026, 11, 7, 9));
assert.deepEqual(values, { pr: '', Date: '2026-12-07' });

// Every copy of a blank is filled; an empty blank stays so it is easy to spot.
assert.equal(fillTemplate(body, { pr: '#42', date: '2026-12-07' }), 'Review #42 in {{ repo }} on 2026-12-07. Then #42 again. Not a blank: {{1x}} {{}}');
assert.equal(fillTemplate('a {{x}}', { x: '  ' }), 'a {{x}}');
// A value with $ signs is inserted as is.
assert.equal(fillTemplate('cost {{x}}', { x: '$& $1' }), 'cost $& $1');

assert.equal(insertTemplate('', 'T', 'append'), 'T');
assert.equal(insertTemplate('  \n', 'T', 'append'), 'T');
assert.equal(insertTemplate('Hello\n\n', 'T', 'append'), 'Hello\n\nT');
assert.equal(insertTemplate('Hello', 'T', 'replace'), 'T');

const template = { id: '1', name: 'Fix build', body: 'Fix the failing CI' } as PromptTemplate;
assert.ok(matchesTemplate(template, ''));
assert.ok(matchesTemplate(template, 'BUILD'));
assert.ok(matchesTemplate(template, 'ci'));
assert.ok(!matchesTemplate(template, 'deploy'));

console.log('promptTemplates tests passed');
