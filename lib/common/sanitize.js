/**
 * Assainissement HTML (CONVENTIONS-SUITE-OSM S9, S19) par un VRAI parseur
 * HTML (`sanitize-html`, basé sur htmlparser2, JS pur : aucune dépendance
 * native ni étape de build). Jamais par expression régulière — contournable
 * par du HTML malformé (ex. `<scr<script>ipt>`).
 *
 * Liste blanche stricte, aucun attribut conservé sauf `href` sur les liens
 * (schémas http/https/mailto, forcé en `rel="noopener noreferrer"`) et un
 * sous-ensemble de propriétés typographiques dans `style`. Comportement de
 * référence : OSM-BDC.
 *
 * S19 (aucune ressource externe dans le contenu utilisateur) : les images ne
 * peuvent pointer que vers un chemin interne à l'outil, jamais vers un domaine
 * extérieur. Chaque outil qui autorise `img` DOIT fournir `internalImgPattern`
 * (l'expression régulière de ses propres chemins de fichiers internes) ; sans
 * elle, `img` est retiré de la liste blanche par défaut sécurisé (pas d'image
 * du tout plutôt qu'une image non contrôlée).
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

const sanitizeLib = require('sanitize-html');

const DEFAULT_ALLOWED_TAGS = [
    'b', 'strong', 'i', 'em', 'u', 'p', 'br', 'ul', 'ol', 'li', 'div', 'span',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'blockquote', 'a', 'hr',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'del', 'img', 'figure', 'figcaption'
];

const ALLOWED_STYLES = {
    '*': {
        'color': [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i, /^[a-z]{3,20}$/i],
        'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i, /^[a-z]{3,20}$/i],
        'font-size': [/^\d{1,3}(\.\d+)?(px|pt|em|rem|%)$/],
        'font-family': [/^[\w\s",'-]{1,80}$/],
        'font-weight': [/^(normal|bold|bolder|lighter|[1-9]00)$/],
        'font-style': [/^(normal|italic)$/],
        'text-align': [/^(left|right|center|justify)$/],
        'text-decoration': [/^(none|underline|line-through)$/],
        'width': [/^\d{1,4}(px|%)$/],
        'max-width': [/^\d{1,4}(px|%)$/],
        'height': [/^(auto|\d{1,4}(px|%))$/],
        'float': [/^(left|right|none)$/],
        'display': [/^(block|inline|inline-block|table)$/],
        'margin': [/^(auto|0|[\d.]{1,6}(px|em|rem|%))(\s+(auto|0|[\d.]{1,6}(px|em|rem|%))){0,3}$/],
        'margin-left': [/^(auto|0|[\d.]{1,6}(px|em|rem|%))$/],
        'margin-right': [/^(auto|0|[\d.]{1,6}(px|em|rem|%))$/],
        'border-collapse': [/^(collapse|separate)$/],
        'vertical-align': [/^(top|middle|bottom|baseline)$/],
        'border-left': [/^[\d.]{1,4}px solid (#[0-9a-f]{3,8}|[a-z]{3,20})$/i],
        'border': [/^[\d.]{1,4}px solid (#[0-9a-f]{3,8}|[a-z]{3,20})$/i],
        'border-radius': [/^[\d.]{1,4}px$/],
        'padding': [/^(0|[\d.]{1,5}(px|em|rem))(\s+(0|[\d.]{1,5}(px|em|rem))){0,3}$/]
    }
};

/**
 * Construit une fonction `sanitizeHtml(html)` prête à l'emploi.
 * @param {object} [opts]
 * @param {string[]} [opts.allowedTags]        Défaut : DEFAULT_ALLOWED_TAGS
 * @param {RegExp}   [opts.internalImgPattern]  Chemins internes autorisés pour <img src>
 */
function buildSanitizer(opts = {}) {
    const allowedTags = (opts.allowedTags || DEFAULT_ALLOWED_TAGS).filter(t =>
        t !== 'img' || opts.internalImgPattern
    );
    const internalImgPattern = opts.internalImgPattern;

    const options = {
        allowedTags,
        allowedAttributes: {
            a: ['href', 'target', 'rel'],
            img: ['src', 'alt', 'title', 'width', 'height'],
            '*': ['style']
        },
        allowedStyles: ALLOWED_STYLES,
        allowedSchemes: ['http', 'https', 'mailto'],
        allowProtocolRelative: false,
        allowedSchemesAppliedToAttributes: ['href'],
        disallowedTagsMode: 'discard',
        nonTextTags: ['script', 'style', 'textarea', 'noscript', 'iframe', 'object', 'embed'],
        // une image dont la source n'est pas interne perd son src, puis est retiree
        // par exclusiveFilter : rien d'exterieur n'est charge depuis du contenu utilisateur.
        exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
        transformTags: {
            img: (tagName, attribs) => {
                const src = String(attribs.src || '');
                const ok = internalImgPattern ? internalImgPattern.test(src) : false;
                const out = {};
                if (ok) {
                    out.src = src;
                    if (attribs.alt) out.alt = String(attribs.alt).slice(0, 200);
                    if (attribs.title) out.title = String(attribs.title).slice(0, 200);
                    if (/^\d{1,4}$/.test(String(attribs.width || ''))) out.width = attribs.width;
                    if (/^\d{1,4}$/.test(String(attribs.height || ''))) out.height = attribs.height;
                    if (attribs.style) out.style = attribs.style;
                }
                return { tagName: 'img', attribs: out };
            },
            a: (tagName, attribs) => {
                const href = String(attribs.href || '');
                const safe = /^(https?:\/\/|mailto:|#|\/)/i.test(href) ? href : '#';
                return { tagName: 'a', attribs: { href: safe, target: '_blank', rel: 'noopener noreferrer' } };
            }
        }
    };

    return function sanitizeHtml(html) {
        if (typeof html !== 'string') return '';
        try { return sanitizeLib(html, options); } catch (e) { return ''; }
    };
}

module.exports = { buildSanitizer, DEFAULT_ALLOWED_TAGS };
