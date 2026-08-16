/**
 * SSO-lite entre outils (chantier 4 option B, PLAN-SOCLE-SUITE-OSM.md).
 *
 * N'a d'effet que si l'outil active le mode cookie partage (COOKIE_DOMAIN) :
 * sinon req.session.identity n'est jamais consulte par un autre outil et
 * cette middleware ne fait rien d'observable.
 *
 * Principe : la session peut transporter une identite commune
 * (req.session.identity = { username }), mais jamais un role commun — le
 * role est propre a chaque outil (annuaire, un role par outil). Le role
 * resolu par chaque outil est range dans un espace de noms par outil
 * (req.session.rolesByTool[toolSlug]), jamais dans un champ plat partage :
 * avec un cookie/store reellement communs, un champ plat comme
 * req.session.user serait le MEME objet pour tous les outils qui l'écrivent
 * sous ce nom — le role decide par un outil serait alors visible tel quel
 * par un autre sans jamais etre revalide, une elevation de privilege
 * inter-outils. Chaque outil continue de lire/ecrire SON PROPRE
 * req.session.user local (aucun site d'appel a changer) ; cette middleware
 * se contente de le peupler, une fois, en miroir de
 * req.session.rolesByTool[toolSlug], quand la session arrive d'un login
 * fait sur un autre outil.
 *
 * Deconnexion locale : la route /logout de l'outil doit ranger
 * `null` (pas `delete`) dans req.session.rolesByTool[toolSlug] pour marquer
 * un logout explicite. La distinction "jamais resolu" (absent du tout, cle
 * inexistante) vs "resolu puis explicitement deconnecte" (present, valant
 * null) est ce qui empeche cette middleware de ressusciter la session sur
 * cet outil des la requete suivante — sans elle, deconnecter un outil dont
 * la seule trace est "role absent" serait indiscernable d'un outil jamais
 * visite, et la deconnexion locale ne durerait jamais plus d'une requete.
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

/**
 * Construit la middleware de resolution SSO. A inserer avant requireAuth.
 * - toolSlug : identifiant de l'outil (ex. 'osm-bdc'), espace de noms dans
 *   req.session.rolesByTool.
 * - utilisateurAnnuaire(username) : meme fonction que celle deja utilisee
 *   par la route /login de l'outil — doit renvoyer null si le compte n'a
 *   pas de role actif sur cet outil, sinon { username, displayName, role, ... }.
 */
function buildSsoResolver({ toolSlug, utilisateurAnnuaire }) {
  return function resolveSsoIdentity(req, res, next) {
    if (req.session && req.session.identity) {
      req.session.rolesByTool = req.session.rolesByTool || {};
      if (!(toolSlug in req.session.rolesByTool)) {
        const compte = utilisateurAnnuaire(req.session.identity.username);
        req.session.rolesByTool[toolSlug] = compte
          ? { username: compte.username, displayName: compte.displayName, role: compte.role }
          : null;
      }
      if (req.session.rolesByTool[toolSlug] && !req.session.user) {
        req.session.user = req.session.rolesByTool[toolSlug];
      }
    }
    next();
  };
}

module.exports = { buildSsoResolver };
