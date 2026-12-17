/**
 * Tests d'intégration en navigateur réel (headless), pas seulement en jsdom/vm.
 *
 * Pourquoi ce fichier existe : deux bogues réels (suppression d'une note du
 * tableau blanc, resélection d'une forme) et une régression de CSP
 * (login.html) n'ont été trouvés qu'en pilotant un vrai Chrome — la logique
 * pure et les vérifications statiques (test/core.test.js, test/browser.test.js)
 * ne peuvent pas détecter une capture de pointeur qui avale un clic, ni un
 * <script> bloqué silencieusement par la CSP. Voir CONTEXTE-PROJET_OSM-DASHBOARD.md
 * (chantier « pages plein écran ») pour le détail des deux bogues.
 *
 * Ne télécharge et n'installe aucun navigateur : pilote un Chrome/Chromium
 * déjà présent sur la machine (puppeteer-core seul, JS pur, conforme à la
 * convention « aucune dépendance native »). Si aucun n'est trouvé, les tests
 * de ce fichier sont marqués SKIP (pas d'échec, pas de faux positif silencieux
 * — le résultat le dit explicitement) plutôt que de casser `npm test` sur une
 * machine sans navigateur.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3985;
const BASE = `http://127.0.0.1:${PORT}`;

/** Résout un exécutable Chrome/Chromium déjà installé, sans jamais en télécharger. */
function findBrowser() {
    const candidats = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_PATH,
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/opt/google/chrome/google-chrome'
    ].filter(Boolean);
    return candidats.find(p => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}

const CHROME_PATH = findBrowser();
const skip = CHROME_PATH ? false
    : 'Aucun Chrome/Chromium trouvé (PUPPETEER_EXECUTABLE_PATH, CHROME_PATH, ni chemin usuel). ' +
      'Ce fichier vérifie une vraie interaction navigateur (capture de pointeur, CSP) : ' +
      'pas de repli en jsdom possible sans perdre ce qu\'il teste.';

describe('Navigateur réel (headless) — login et tableau blanc', { skip }, () => {
    let server, workdir, browser, page;
    const erreursConsole = [];

    before(async () => {
        // Même isolement que test/server.test.js et test/roles.test.js : dossier
        // temporaire dédié, jamais le vrai projet.
        workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-e2e-'));
        fs.cpSync(path.join(__dirname, '..', 'public'), path.join(workdir, 'public'), { recursive: true });
        fs.cpSync(path.join(__dirname, '..', 'lib'), path.join(workdir, 'lib'), { recursive: true });
        fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(workdir, 'server.js'));
        fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(workdir, 'node_modules'));

        process.env.PORT = String(PORT);
        process.chdir(workdir);
        ({ server } = require(path.join(workdir, 'server.js')));
        await new Promise(r => setTimeout(r, 700));

        browser = await require('puppeteer-core').launch({
            executablePath: CHROME_PATH,
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox'],
            // Sans ça, le viewport headless par défaut (800x600) déclenche le
            // mode mobile de l'appli (isMobile()), qui refuse silencieusement
            // le mode édition — trouvé en écrivant ce test.
            defaultViewport: { width: 1280, height: 900 }
        });
        page = await browser.newPage();
        page.on('console', (msg) => { if (msg.type() === 'error') erreursConsole.push(msg.text()); });
        page.on('pageerror', (e) => erreursConsole.push('pageerror: ' + e.message));
    });

    after(async () => {
        await browser?.close();
        await new Promise(r => server.close(r));
        fs.rmSync(workdir, { recursive: true, force: true });
    });

    test('login.html : la CSP n\'empêche pas le script (thème appliqué, pas d\'erreur console)', async () => {
        await page.goto(`${BASE}/login.html`, { waitUntil: 'networkidle0' });
        const bg = await page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--bg-color').trim());
        assert.ok(bg, 'login.js doit s\'exécuter (variable de thème posée) — sinon la CSP le bloque');
    });

    test('login.html?error=1 affiche le bandeau d\'erreur', async () => {
        await page.goto(`${BASE}/login.html?error=1`, { waitUntil: 'networkidle0' });
        const visible = await page.evaluate(() => !document.getElementById('login-error').hidden);
        assert.equal(visible, true);
    });

    test('connexion réelle par le formulaire', async () => {
        await page.goto(`${BASE}/login.html`, { waitUntil: 'networkidle0' });
        await page.type('input[name="username"]', 'admin');
        await page.type('input[name="password"]', 'ChangeMoi123!');
        await Promise.all([
            page.waitForNavigation({ waitUntil: 'networkidle0' }),
            page.click('form button[type=submit]')
        ]);
        assert.equal(page.url(), BASE + '/');
    });

    test('assistant de premier lancement : obligatoire, valide la confirmation, page vide guidée', async () => {
        await page.waitForSelector('#setup-modal:not(.hidden)', { timeout: 10000 });
        await page.type('#setup-title', 'E2E Tableau');
        await page.type('#setup-pass', 'NouveauMdp2026');
        await page.type('#setup-confirm', 'AutreMotDePasse');
        await page.click('#setup-save');
        await page.waitForSelector('#setup-error:not(.hidden)', { timeout: 3000 });
        await page.evaluate(() => { document.getElementById('setup-confirm').value = ''; });
        await page.type('#setup-confirm', 'NouveauMdp2026');
        await page.click('input[name="setup-start"][value="empty"]');
        await page.click('#setup-save');
        await page.waitForSelector('#setup-modal.hidden', { timeout: 5000 });
        assert.equal(await page.$('#default-pass-banner'), null, 'le bandeau disparaît');
        assert.equal(await page.$eval('#app-title', el => el.textContent), 'E2E Tableau');
        assert.ok(await page.$('.empty-page [data-empty="starter"]'), 'page vide : actions proposées');
    });

    test('page d\'accueil prête depuis l\'état vide : widgets créés, aucun outil absent affiché', async () => {
        await page.click('.empty-page [data-empty="starter"]');
        await page.waitForFunction(() => document.querySelectorAll('#canvas-container .card').length >= 3, { timeout: 8000 });
        const n = await page.$$eval('#canvas-container .card', els => els.length);
        // Aucun autre outil de la suite ne tourne pendant le test : horloge, notes et liens seulement.
        assert.equal(n, 3, 'pas de widget d\'indicateurs pour un outil injoignable');
        const cfg = await page.evaluate(() => fetch('/api/config').then(r => r.json()));
        assert.equal(cfg.pages[0].blocks.length, 3, 'la page est enregistrée côté serveur');
    });

    test('mode édition, création d\'une page tableau blanc via la modale', async () => {
        await page.waitForSelector('#toggle-edit-mode:not(.hidden)', { timeout: 10000 });
        await page.click('#toggle-edit-mode');
        await page.waitForSelector('[data-action="add-page"]', { timeout: 5000 });
        await page.click('[data-action="add-page"]');
        await page.waitForSelector('#page-modal:not(.hidden)', { timeout: 5000 });
        await page.type('#pm-name', 'E2E Diagramme');
        await page.click('.page-type-option[data-kind="whiteboard"]');
        await page.click('#pm-save');
        await page.waitForSelector('.wb-toolbar', { timeout: 5000 });
        assert.ok(await page.$('.wb-toolbar'));
    });

    let canvasBox;
    test('outil rectangle : dessiner une forme par glissement', async () => {
        // rect/ellipse/... sont regroupés derrière le bouton « Formes » (popover).
        await page.click('[data-action="wb-shapes-toggle"]');
        await page.waitForSelector('[data-action="wb-tool"][data-tool="rect"]', { timeout: 3000 });
        await page.click('[data-action="wb-tool"][data-tool="rect"]');
        canvasBox = await page.$eval('.wb-canvas', el => {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y };
        });
        await page.mouse.move(canvasBox.x + 80, canvasBox.y + 60);
        await page.mouse.down();
        await page.mouse.move(canvasBox.x + 260, canvasBox.y + 180, { steps: 5 });
        await page.mouse.up();
        await new Promise(r => setTimeout(r, 150));
        const n = await page.$$eval('.wb-shape-g[data-shape]', els => els.length);
        assert.equal(n, 1);
    });

    test('outil ellipse : dessiner une deuxième forme', async () => {
        await page.click('[data-action="wb-shapes-toggle"]');
        await page.waitForSelector('[data-action="wb-tool"][data-tool="ellipse"]', { timeout: 3000 });
        await page.click('[data-action="wb-tool"][data-tool="ellipse"]');
        await page.mouse.move(canvasBox.x + 420, canvasBox.y + 60);
        await page.mouse.down();
        await page.mouse.move(canvasBox.x + 600, canvasBox.y + 180, { steps: 5 });
        await page.mouse.up();
        await new Promise(r => setTimeout(r, 150));
        const n = await page.$$eval('.wb-shape-g[data-shape]', els => els.length);
        assert.equal(n, 2);
    });

    test('connecteur entre les deux formes', async () => {
        await page.click('[data-action="wb-tool"][data-tool="connector"]');
        const shapes = await page.$$eval('.wb-shape-g[data-shape]', els => els.map(el => {
            const r = el.getBoundingClientRect();
            return { id: el.dataset.shape, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
        }));
        assert.equal(shapes.length, 2);
        await page.mouse.move(shapes[0].cx, shapes[0].cy);
        await page.mouse.down();
        await page.mouse.move(shapes[1].cx, shapes[1].cy, { steps: 10 });
        await page.mouse.up();
        await new Promise(r => setTimeout(r, 150));
        // .wb-connector (trait visible) : un par connecteur. .wb-connector-hit
        // (trait invisible plus large, superposé pour la sélection) en double
        // chaque data-connector — non compté ici.
        const n = await page.$$eval('.wb-connector[data-connector]', els => els.length);
        assert.equal(n, 1);
    });

    test('sélectionner une forme déjà existante (régression réelle : capturait le clic et bloquait la sélection)', async () => {
        await page.click('[data-action="wb-tool"][data-tool="select"]');
        // Désélectionne d'abord (point vide, dans le viewport).
        await page.mouse.click(canvasBox.x + 700, canvasBox.y + 400);
        await new Promise(r => setTimeout(r, 150));
        assert.equal(await page.$('.wb-style'), null, 'rien ne doit être sélectionné ici');

        const shape = await page.$eval('.wb-shape-g[data-shape] rect', el => {
            const r = el.getBoundingClientRect();
            return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
        });
        await page.mouse.click(shape.cx, shape.cy);
        await new Promise(r => setTimeout(r, 150));
        assert.ok(await page.$('.wb-style'), 'le panneau de style doit apparaître après un clic sur une forme existante');
    });

    test('suppression de la forme sélectionnée : son connecteur disparaît aussi', async () => {
        await page.click('[data-action="wb-delete-selected"]');
        await new Promise(r => setTimeout(r, 150));
        assert.equal(await page.$$eval('.wb-shape-g[data-shape]', els => els.length), 1);
        assert.equal(await page.$$eval('.wb-connector[data-connector]', els => els.length), 0);
    });

    test('note : texte saisi hors mode édition, persistant après rechargement', async () => {
        await page.click('[data-action="wb-tool"][data-tool="note"]');
        await page.mouse.click(canvasBox.x + 100, canvasBox.y + 300);
        await new Promise(r => setTimeout(r, 150));
        await page.click('#toggle-edit-mode');   // sortir du mode édition : la zone de texte s'active
        await new Promise(r => setTimeout(r, 150));

        const textarea = await page.$('.wb-shape-text-note .wb-shape-text');
        assert.ok(textarea, 'la note doit avoir une zone de texte activée hors édition');
        await textarea.click();
        await textarea.type('Texte E2E');
        await page.click('body');
        // save() debounce (400 ms, voir public/app.js) avant l'envoi réseau :
        // sans marge suffisante ici, le rechargement suivant arrive avant que
        // le texte n'ait atteint le serveur.
        await new Promise(r => setTimeout(r, 800));

        await page.reload({ waitUntil: 'networkidle0' });
        await new Promise(r => setTimeout(r, 300));
        // La page sélectionnée n'est pas forcément restaurée après rechargement :
        // revenir explicitement sur l'onglet du tableau blanc.
        const tabs = await page.$$('.tab-btn [data-action="switch-page"]');
        for (const t of tabs) {
            const label = await page.evaluate(el => el.textContent, t);
            if (label.includes('E2E Diagramme')) { await t.click(); break; }
        }
        await new Promise(r => setTimeout(r, 300));
        const texte = await page.$eval('.wb-shape-text-note .wb-shape-text', el => el.value);
        assert.equal(texte, 'Texte E2E');
    });

    test('formes supplémentaires : triangle et losange via le sélecteur « Formes »', async () => {
        // Le test précédent est sorti du mode édition pour activer la zone de
        // texte de la note (hors édition, plus de barre d'outils) : on y revient.
        await page.click('#toggle-edit-mode');
        await page.waitForSelector('.wb-toolbar', { timeout: 5000 });
        await page.click('[data-action="wb-tool"][data-tool="select"]');
        await page.click('[data-action="wb-shapes-toggle"]');
        await page.waitForSelector('[data-action="wb-tool"][data-tool="triangle"]', { timeout: 3000 });
        await page.click('[data-action="wb-tool"][data-tool="triangle"]');
        await page.mouse.move(canvasBox.x + 80, canvasBox.y + 380);
        await page.mouse.down();
        await page.mouse.move(canvasBox.x + 220, canvasBox.y + 480, { steps: 5 });
        await page.mouse.up();
        await new Promise(r => setTimeout(r, 150));

        await page.click('[data-action="wb-shapes-toggle"]');
        await page.waitForSelector('[data-action="wb-tool"][data-tool="diamond"]', { timeout: 3000 });
        await page.click('[data-action="wb-tool"][data-tool="diamond"]');
        await page.mouse.move(canvasBox.x + 320, canvasBox.y + 380);
        await page.mouse.down();
        await page.mouse.move(canvasBox.x + 460, canvasBox.y + 480, { steps: 5 });
        await page.mouse.up();
        await new Promise(r => setTimeout(r, 150));

        const types = await page.$$eval('.wb-shape-g[data-shape]', els => els.map(el => el.dataset.type));
        assert.ok(types.includes('triangle'), 'un triangle doit avoir été créé');
        assert.ok(types.includes('diamond'), 'un losange doit avoir été créé');
    });

    test('losange : centrage vertical du texte par défaut (régression corrigée)', async () => {
        const wrapEl = await page.$('.wb-shape-text-diamond');
        assert.ok(wrapEl, 'le losange doit avoir sa zone de texte');
        const alignItems = await page.evaluate(el => getComputedStyle(el).alignItems, wrapEl);
        assert.equal(alignItems, 'center', 'le texte du losange doit être centré verticalement par défaut');
    });

    test('connecteur : sélectionnable et stylable (couleur, pointillé)', async () => {
        await page.click('[data-action="wb-tool"][data-tool="connector"]');
        const shapes = await page.$$eval('.wb-shape-g[data-shape]', els => els.map(el => {
            const r = el.getBoundingClientRect();
            return { type: el.dataset.type, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
        }));
        const from = shapes.find(s => s.type === 'triangle'), to = shapes.find(s => s.type === 'diamond');
        await page.mouse.move(from.cx, from.cy);
        await page.mouse.down();
        await page.mouse.move(to.cx, to.cy, { steps: 10 });
        await page.mouse.up();
        await new Promise(r => setTimeout(r, 150));

        await page.click('[data-action="wb-tool"][data-tool="select"]');
        const hitBox = await page.$eval('.wb-connector-hit', el => {
            const r = el.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        });
        await page.mouse.click(hitBox.x, hitBox.y);
        await new Promise(r => setTimeout(r, 150));
        assert.ok(await page.$('[data-action="wb-conn-color"]'), 'le panneau de style d\'un connecteur doit apparaître après sélection');

        await page.evaluate(() => {
            const el = document.querySelector('[data-action="wb-conn-color"]');
            el.value = '#ff0000';
            el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await new Promise(r => setTimeout(r, 200));
        const stroke = await page.$eval('.wb-connector[data-connector]', el => el.style.stroke);
        assert.equal(stroke, 'rgb(255, 0, 0)', 'la couleur choisie doit s\'appliquer au trait du connecteur');

        await page.evaluate(() => {
            const el = document.querySelector('[data-action="wb-conn-dash"]');
            el.checked = true;
            el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await new Promise(r => setTimeout(r, 200));
        const dash = await page.$eval('.wb-connector[data-connector]', el => el.style.strokeDasharray);
        assert.notEqual(dash, '', 'le pointillé choisi doit s\'appliquer au trait du connecteur');
    });

    test('aucune erreur console/page sur tout le scénario', () => {
        assert.deepEqual(erreursConsole, []);
    });
});
