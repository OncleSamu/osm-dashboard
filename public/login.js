/* Applique le thème réel du dashboard (couleurs, police, titre) avant
 * l'authentification, via un endpoint public qui n'expose QUE le thème.
 * Fichier externe (pas de <script> inline) : la CSP de la page est
 * script-src 'self', sans unsafe-inline ni nonce. */
(async () => {
    if (new URLSearchParams(location.search).has('error')) {
        document.getElementById('login-error').hidden = false;
    }
    try {
        const r = await fetch('/api/public-theme');
        if (!r.ok) return;
        const { theme = {}, title, favicon } = await r.json();
        const root = document.documentElement;

        if (theme.bg)      root.style.setProperty('--bg-color', theme.bg);
        if (theme.cardBg)  root.style.setProperty('--card-bg', theme.cardBg);
        if (theme.text)    root.style.setProperty('--text-main', theme.text);
        if (theme.primary) root.style.setProperty('--primary-color', theme.primary);
        if (theme.font)    root.style.setProperty('--font-family', theme.font);
        if (theme.radius)  root.style.setProperty('--radius', theme.radius + 'px');

        if (title) {
            document.getElementById('login-title').textContent = title.replace(/^[\s\p{Emoji}]+/u, '').trim() || title;
            document.title = 'Connexion — ' + title;
        }
        // Un emoji de favicon devient le logo affiché.
        if (favicon && favicon.length <= 4 && !favicon.startsWith('http') && !favicon.startsWith('/')) {
            document.getElementById('login-logo').textContent = favicon;
            document.getElementById('favicon').href =
                `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${favicon}</text></svg>`;
        }
    } catch { /* endpoint indisponible : on garde le style par défaut */ }
})();
