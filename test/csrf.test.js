const { test, describe } = require('node:test');
const assert = require('node:assert');
const { tokenFor, csrfProtection, safeEqual } = require('../lib/common/csrf');

describe('tokenFor', () => {
    test('crée un jeton et le mémorise dans la session', () => {
        const sess = {};
        const t = tokenFor(sess);
        assert.equal(typeof t, 'string');
        assert.equal(t.length, 64);        // 32 octets en hex
        assert.equal(tokenFor(sess), t);   // idempotent
    });
    test('session absente -> null', () => {
        assert.equal(tokenFor(null), null);
    });
});

describe('safeEqual', () => {
    test('vrai si identiques, faux sinon', () => {
        assert.ok(safeEqual('abc', 'abc'));
        assert.ok(!safeEqual('abc', 'abd'));
        assert.ok(!safeEqual('abc', 'abcd'));
        assert.ok(!safeEqual('', 'x'));
    });
});

describe('csrfProtection', () => {
    const mkRes = () => {
        const r = { code: null, body: null };
        r.status = (c) => { r.code = c; return r; };
        r.json = (b) => { r.body = b; return r; };
        return r;
    };

    test('laisse passer une lecture (GET)', () => {
        let called = false;
        csrfProtection({ method: 'GET' }, mkRes(), () => { called = true; });
        assert.ok(called);
    });

    test('refuse une écriture sans jeton (403)', () => {
        const res = mkRes();
        let called = false;
        csrfProtection({ method: 'POST', get: () => null, session: { csrfToken: 'x' }, body: {} },
            res, () => { called = true; });
        assert.ok(!called);
        assert.equal(res.code, 403);
    });

    test('refuse un mauvais jeton', () => {
        const res = mkRes();
        csrfProtection({ method: 'POST', get: () => 'faux', session: { csrfToken: 'vrai' }, body: {} },
            res, () => {});
        assert.equal(res.code, 403);
    });

    test('accepte le bon jeton en en-tête', () => {
        let called = false;
        csrfProtection({ method: 'POST', get: (h) => h === 'X-CSRF-Token' ? 'bon' : null, session: { csrfToken: 'bon' }, body: {} },
            mkRes(), () => { called = true; });
        assert.ok(called);
    });

    test('accepte le jeton dans le corps (_csrf) en repli', () => {
        let called = false;
        csrfProtection({ method: 'POST', get: () => null, session: { csrfToken: 'bon' }, body: { _csrf: 'bon' } },
            mkRes(), () => { called = true; });
        assert.ok(called);
    });
});
