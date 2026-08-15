/**
 * Garde-fous sur les scripts du navigateur.
 *
 * Ces bugs sont invisibles pour `node --check` : ils n'apparaissent qu'au
 * chargement, en croisant plusieurs fichiers. Un seul suffit à rendre la page
 * blanche et tous les boutons inertes.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const P = (f) => path.join(__dirname, '..', 'public', f);
const core = fs.readFileSync(P('osm-core.js'), 'utf8');
const app = fs.readFileSync(P('app.js'), 'utf8');
const html = fs.readFileSync(P('index.html'), 'utf8');

/** Déclarations de premier niveau (const/let/function en début de ligne). */
const topLevelDecls = (src) => {
    const out = new Set();
    for (const m of src.matchAll(/^(?:const|let|function|class)\s+(\w+)/gm)) out.add(m[1]);
    return out;
};

describe('Scripts navigateur — collisions de scope global', () => {
    test('osm-core.js et app.js ne déclarent pas le même identifiant', () => {
        // Deux <script> classiques partagent le scope global : une redéclaration
        // en `const` lève une SyntaxError et app.js n'est jamais exécuté.
        const dupes = [...topLevelDecls(core)].filter(n => topLevelDecls(app).has(n));
        assert.deepEqual(dupes, [],
            `Redéclaré dans les deux fichiers : ${dupes.join(', ')} — la page sera blanche.`);
    });

    test('les deux scripts sont syntaxiquement valides', () => {
        assert.doesNotThrow(() => new vm.Script(core, { filename: 'osm-core.js' }));
        assert.doesNotThrow(() => new vm.Script(app, { filename: 'app.js' }));
    });

    test('osm-core.js est chargé AVANT app.js', () => {
        // On compare les balises <script>, pas la 1re occurrence du texte :
        // « app.js » apparaît aussi dans des commentaires HTML plus haut.
        const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]);
        const iCore = scripts.indexOf('osm-core.js');
        const iApp = scripts.indexOf('app.js');

        assert.ok(iCore !== -1, 'osm-core.js doit être chargé dans index.html');
        assert.ok(iApp !== -1, 'app.js doit être chargé dans index.html');
        assert.ok(iCore < iApp, 'osm-core.js doit précéder app.js : app.js utilise ses fonctions');
    });
});

describe('Scripts navigateur — références au DOM', () => {
    test('tout $(\'#id\') d\'app.js correspond à un id présent dans index.html', () => {
        const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
        const used = new Set([...app.matchAll(/\$\('#([\w-]+)'\)/g)].map(m => m[1]));

        // Certains éléments sont générés dynamiquement par les renderers de pages
        // plein écran (calendrier, etc.) : ils n'existent pas dans index.html statique,
        // mais sont présents au moment où on les interroge (après rendu de la page).
        const dynamic = /^(calp-|wb-|tm-|kb-|default-pass-)/;

        const missing = [...used].filter(id => !ids.has(id) && !dynamic.test(id));
        assert.deepEqual(missing, [],
            `Introuvables dans index.html : ${missing.join(', ')} — addEventListener sur null lèvera.`);
    });
});

describe('osm-core.js — contrat avec app.js', () => {
    test('expose bien toutes les fonctions attendues par app.js', () => {
        const exported = require(P('osm-core.js'));
        ['esc', 'safeUrl', 'clampCols', 'getSections', 'flatLinks', 'matchLink',
            'cellsTaken', 'layoutCanvas', 'deadlineClass', 'SIZE_CYCLE']
            .forEach(fn => assert.ok(exported[fn] !== undefined, `${fn} doit être exporté`));
    });

    test('app.js utilise SIZE_CYCLE sans le redéclarer', () => {
        assert.ok(app.includes('SIZE_CYCLE'), 'app.js doit l\'utiliser');
        assert.ok(!/^const SIZE_CYCLE/m.test(app), 'mais surtout pas le redéclarer');
    });
});
