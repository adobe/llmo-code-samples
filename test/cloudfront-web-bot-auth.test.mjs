import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const signed = {
    'signature-agent': { value: '"https://agent.example"' },
    'signature-input': { value: 'sig1=("@authority" "signature-agent");tag="web-bot-auth"' },
    signature: { value: 'sig1=:YWJjZA==:' },
};

function sourceOf({ file }) {
    return readFileSync(new URL(file, import.meta.url), 'utf8');
}

function run(sample, headers, { uri = '/', logFailure = false, encoder = Buffer } = {}) {
    const records = [];
    const groups = [];
    const messages = [];
    const request = { uri, headers: structuredClone(headers) };
    let source = sourceOf(sample);
    if (sample.disableLogging) {
        source = source.replace(/var LOG_WEB_BOT_AUTH = (?:true|false);/, 'var LOG_WEB_BOT_AUTH = false;');
    }
    // Load only the checked-in sample, replacing the CloudFront-only import with a stub.
    const handler = runInNewContext(source.replace("import cf from 'cloudfront';", '') + '\nhandler;', {
        Buffer: encoder,
        console: { log: (message) => messages.push(message) },
        cf: {
            logCustomData(payload) {
                if (logFailure) throw new Error('test logging failure');
                records.push(payload);
            },
            createRequestOriginGroup(group) {
                groups.push(structuredClone(group));
            },
        },
    });
    assert.equal(handler({ request }), request);
    return { records, request: structuredClone(request), groups, messages };
}

const combined = { file: '../optimize-at-edge/cloudfront/cloudfront-function/viewer-request.js' };
const routingOnly = { ...combined, disableLogging: true };
const loggingOnly = { file: '../cdn-log-forwarding/cloudfront/web-bot-auth/viewer-request.js' };

function decode(record) {
    assert.match(record, /^wba1\.[A-Za-z0-9_-]+$/);
    return JSON.parse(Buffer.from(record.slice(5), 'base64url').toString('utf8'));
}

test('captures an exact record while preserving routing on each branch', () => {
    for (const [headers, uri] of [
        [{ ...signed, 'user-agent': { value: 'GPTBot' } }, '/'],
        [{ ...signed, 'user-agent': { value: 'Mozilla' } }, '/'],
        [{ ...signed, 'user-agent': { value: 'GPTBot' } }, '/main.css'],
        [{ ...signed, 'user-agent': { value: 'GPTBot' }, 'x-edgeoptimize-request': { value: '1' } }, '/'],
    ]) {
        const before = run(routingOnly, headers, { uri });
        const after = run(combined, headers, { uri });
        assert.deepEqual(before.records, []);
        assert.deepEqual(after.request, before.request);
        assert.deepEqual(after.groups, before.groups);
        assert.equal(before.groups.length, uri === '/' && headers['user-agent'].value === 'GPTBot'
            && !headers['x-edgeoptimize-request'] ? 1 : 0);
        assert.equal(after.records.length, 1);
        assert.deepEqual(decode(after.records[0]), {
            a: signed['signature-agent'].value,
            i: signed['signature-input'].value,
            s: signed.signature.value,
        });
    }
});

test('keeps logging helpers in sync across the two deployable samples', () => {
    const helperBlock = (sample) => {
        const block = sourceOf(sample).match(/^var MAX_CUSTOM_LOG_BYTES = .*;\n[\s\S]*?^function logWebBotAuth\(headers\) \{[\s\S]*?^\}/m);
        assert.ok(block, `missing logging helpers in ${sample.file}`);
        return block[0];
    };
    assert.equal(helperBlock(routingOnly), helperBlock(loggingOnly));
});

test('combines all three dictionary headers in field-line order', () => {
    const multiple = (first, second) => ({ value: first, multiValue: [{ value: first }, { value: second }] });
    const headers = {
        'signature-agent': multiple('sig1="https://agent.example"', 'sig2="https://other.example"'),
        'signature-input': multiple(signed['signature-input'].value, 'sig2=("@authority")'),
        signature: multiple(signed.signature.value, 'sig2=:YWJjZA==:'),
    };
    for (const sample of [combined, loggingOnly]) {
        const { records } = run(sample, headers);
        assert.equal(records.length, 1);
        assert.deepEqual(decode(records[0]), {
            a: 'sig1="https://agent.example", sig2="https://other.example"',
            i: `${signed['signature-input'].value}, sig2=("@authority")`,
            s: `${signed.signature.value}, sig2=:YWJjZA==:`,
        });
    }
});

test('lets unsigned and incomplete requests keep routing without recording headers', () => {
    for (const headers of [{}, { ...signed, signature: { value: ' ' } }, {
        'signature-agent': signed['signature-agent'],
        signature: signed.signature,
    }]) {
        const routed = { ...headers, 'user-agent': { value: 'GPTBot' } };
        const { records, groups } = run(combined, routed);
        assert.deepEqual(records, []);
        assert.deepEqual(groups, run(routingOnly, routed).groups);
    }
});

test('keeps an 800-byte payload and drops the next size including UTF-8 bytes', () => {
    const base = { a: signed['signature-agent'].value, i: signed['signature-input'].value, s: signed.signature.value };
    // 596 UTF-8 JSON bytes yield 795 unpadded base64url bytes, plus the 5-byte prefix.
    const remaining = 596 - Buffer.byteLength(JSON.stringify(base));
    const extra = '\u00e9' + 'x'.repeat(remaining - 2);
    const headers = { ...signed, 'signature-input': { value: base.i + extra } };
    const oversized = { ...headers, 'signature-input': { value: base.i + extra + 'x' } };
    for (const sample of [combined, loggingOnly]) {
        const { records } = run(sample, headers);
        assert.equal(records.length, 1);
        assert.equal(encodeURIComponent(records[0]).length, 800);
        assert.equal(decode(records[0]).i, base.i + extra);
        assert.deepEqual(run(sample, oversized).records, []);
    }
});

test('logging-only sample leaves signed, unsigned, and incomplete requests unchanged', () => {
    const bot = {
        'user-agent': { value: 'GPTBot' },
        'x-edgeoptimize-config': { value: 'original' },
    };
    for (const [headers, expected] of [
        [{ ...bot, ...signed }, run(combined, signed).records],
        [bot, []],
        [{ ...bot, 'signature-agent': signed['signature-agent'] }, []],
    ]) {
        const { request, groups, records } = run(loggingOnly, headers);
        assert.deepEqual(request, { uri: '/', headers });
        assert.deepEqual(groups, []);
        assert.deepEqual(records, expected);
    }
});

test('logging-only sample returns the original request when logging fails', () => {
    const { request, groups, records, messages } = run(loggingOnly, signed, { logFailure: true });
    assert.deepEqual(request, { uri: '/', headers: signed });
    assert.deepEqual(groups, []);
    assert.deepEqual(records, []);
    assert.deepEqual(messages, ['Unable to write Web Bot Auth custom access-log data']);
});

test('surfaces a log failure without exposing headers or changing routing', () => {
    const headers = { ...signed, 'user-agent': { value: 'GPTBot' } };
    const before = run(routingOnly, headers);
    const after = run(combined, headers, { logFailure: true });
    assert.deepEqual(after.request, before.request);
    assert.deepEqual(after.groups, before.groups);
    assert.deepEqual(after.records, []);
    assert.deepEqual(after.messages, ['Unable to write Web Bot Auth custom access-log data', ...before.messages]);
});

test('skips logging when encoding fails without changing request handling in either sample', () => {
    const headers = { ...signed, 'user-agent': { value: 'GPTBot' } };
    const encoder = { from() { throw new Error('test encoding failure'); } };
    for (const [sample, baseline] of [[loggingOnly, loggingOnly], [combined, routingOnly]]) {
        const before = run(baseline, headers);
        const after = run(sample, headers, { encoder });
        assert.deepEqual(after.request, before.request);
        assert.deepEqual(after.groups, before.groups);
        assert.deepEqual(after.records, []);
        assert.deepEqual(after.messages, ['Unable to write Web Bot Auth custom access-log data', ...before.messages]);
    }
});
